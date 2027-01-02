import { ConflictException, Injectable } from '@nestjs/common';
import type { BacklogItemsPart } from '../../../contract/backlog/chat';
import type {
  AddItemBody,
  AddTaskBody,
  ChangeTaskBody,
  MoveItemBody,
} from '../../../contract/commands/backlog-actions';
import { Clock } from '../../../core/clock';
import { BacklogRepository, type BacklogTaskRecord } from '../../../history/backlog/backlog.repository';
import { taskFilesKey } from '../../../history/backlog/task-files-key';
import {
  BacklogActionSupport,
  outcome,
  type Backlog,
  type Milestone,
  type Outcome,
  type PlannerContext,
} from './action-support';
import { BacklogQueries } from '../queries';
import { claimOrRefuse } from './task-claim';
import { TaskAttachments } from './task-attachments';
import { TaskMoves } from './task-moves';
import { TaskRunSkip } from './task-run-skip';
import {
  checkNewSlugs,
  checkNotSettled,
  checkChangeAllowed,
  checkNotStartedForChange,
  checkFiles,
  checkNotStartedForDelete,
  checkRunnable,
  isStarted,
} from '../scheduling/task-rules';

/** The actions on the tasks and the backlog items of a backlog; BacklogActions is the door to them. */
@Injectable()
export class BacklogTaskActions {
  constructor(
    private readonly backlogs: BacklogRepository,
    private readonly queries: BacklogQueries,
    private readonly taskRun: TaskRunSkip,
    private readonly clock: Clock,
    private readonly support: BacklogActionSupport,
    private readonly attachments: TaskAttachments,
    private readonly moves: TaskMoves,
  ) {}

  /** Tasks added together go to the end of the plan order; every task that shares a file with another is chained. */
  async addTasks<Context extends PlannerContext | undefined = undefined>(
    actor: string | null,
    name: string,
    body: AddTaskBody[],
    context?: Context,
  ): Promise<Outcome<Context>> {
    const who = this.support.person(actor);
    const backlog = await this.support.load(name, context);
    const reads = this.support.reads(context);
    const existing = await reads.tasks(backlog.id as number);
    const milestones = await reads.milestones(backlog.id as number);
    const slugs = checkNewSlugs(
      body.map((task) => task.id),
      existing.map((task) => task.slug),
    );
    const last = existing.reduce((top, task) => Math.max(top, task.position), 0);
    const keys = await this.keysOf(slugs);
    const added = body.map((task, index) =>
      this.newTask(backlog, slugs[index], keys[index], task, last + index + 1, milestones),
    );
    if (context) this.moves.fixesFirst(added, existing);
    added.forEach(checkFiles);
    added.forEach((task) => checkRunnable(task, backlog.readOnly));
    const { chained, mine } = await this.moves.chainChecked(backlog, existing, added, reads);
    this.moves.checkQueueOrder(milestones, existing, chained);
    const change = await this.support.change(context, name, async (writers) => {
      const saved: BacklogTaskRecord[] = [];
      for (const [index, task] of mine.entries()) {
        const attachments = await this.attachments.claim(task, body[index].attachments ?? []);
        saved.push(await writers.saveTask({ ...task, attachments }));
      }
      // A task saved before the later ones of its batch could not link to them: saved again, it links to every one,
      // and keeps the dependencies and the chain edges it was given, which the first save could not resolve or mark either.
      for (const [index, task] of saved.entries()) {
        const { depends, chained } = mine[index];
        if (depends.length > 0) await writers.saveTask({ ...task, depends, chained });
      }
      await this.moves.writeEdges(writers, chained, mine);
      await this.support.record(writers, backlog.id as number, who, 'add tasks', { tasks: slugs.join(', ') }, context);
    });
    return outcome(this.queries, change, context);
  }

  async changeTask<Context extends PlannerContext | undefined = undefined>(
    actor: string | null,
    name: string,
    slug: string,
    body: ChangeTaskBody,
    context?: Context,
  ): Promise<Outcome<Context>> {
    const who = this.support.person(actor);
    const backlog = await this.support.load(name, context);
    const reads = this.support.reads(context);
    const existing = await reads.tasks(backlog.id as number);
    const task = this.moves.find(existing, slug);
    checkChangeAllowed(task, body);
    checkNotSettled(task);
    const milestones = await reads.milestones(backlog.id as number);
    const changed: BacklogTaskRecord = {
      ...task,
      title: body.title ?? task.title,
      description: body.description ?? task.description,
      repositories: body.repositories ?? task.repositories,
      depends: body.depends ?? task.depends,
      files: body.files ?? task.files,
      proof: body.proof ?? task.proof,
      milestoneId: body.milestone === undefined ? task.milestoneId : this.moves.milestoneId(milestones, body.milestone),
    };
    checkFiles(changed);
    checkRunnable(changed, backlog.readOnly);
    const rest = existing.filter((other) => other.slug !== slug);
    const { placed, moved } =
      body.position === undefined
        ? { placed: changed, moved: [] }
        : this.moves.place(
            rest.filter((other) => other.milestoneId === changed.milestoneId),
            changed,
            body.position,
          );
    const others = rest.map((other) => moved.find(({ slug: movedSlug }) => movedSlug === other.slug) ?? other);
    const { chained, mine } = await this.moves.chainChecked(backlog, others, [placed], reads);
    this.moves.checkQueueOrder(milestones, existing, chained);
    const after: (() => Promise<void>)[] = [];
    const change = await this.support.change(context, name, async (writers) => {
      await claimOrRefuse(writers, task, body.expectedRevision ?? task.revision ?? 0);
      const attachments =
        body.attachments === undefined ? task.attachments : await this.attachments.claim(task, body.attachments);
      await writers.saveTask({ ...mine[0], attachments });
      after.push(() => this.attachments.dropRemoved(task, attachments));
      await this.moves.saveMoved(writers, chained, moved, rest);
      await this.moves.writeEdges(writers, chained, [...mine, ...moved]);
      const facts: Record<string, string> = { task: slug };
      if (changed.description !== task.description) {
        facts.before = task.description;
        facts.after = changed.description;
      }
      await this.support.record(writers, backlog.id as number, who, 'change task', facts, context);
    });
    await this.support.afterCommit(context, after);
    return outcome(this.queries, change, context);
  }

  deleteTask<Context extends PlannerContext | undefined = undefined>(
    actor: string | null,
    name: string,
    slug: string,
    context?: Context,
    expectedRevision?: number,
  ): Promise<Outcome<Context>> {
    return this.remove(actor, name, slug, 'delete task', context, expectedRevision);
  }

  /** The run of a task that has not ended is skipped first, a planned one as it is; then the task is. In a planner's turn the run is left to the tick. */
  async skipTask<Context extends PlannerContext | undefined = undefined>(
    actor: string | null,
    name: string,
    slug: string,
    context?: Context,
  ): Promise<Outcome<Context>> {
    const who = this.support.person(actor);
    const backlog = await this.support.load(name, context);
    const task = this.moves.find(await this.support.reads(context).tasks(backlog.id as number), slug);
    checkNotSettled(task);
    // A planner's turn runs this inside its transaction, which the stop command cannot join: the task is saved
    // skipped and the backlog tick ends its run (TaskRunSkip.endSkipped).
    if (context === undefined) await this.taskRun.end(task.key);
    const change = await this.support.change(context, name, async (writers) => {
      await writers.saveTask({ ...task, status: 'skipped', note: '' });
      await this.support.record(writers, backlog.id as number, who, 'skip task', { task: slug }, context);
    });
    return outcome(this.queries, change, context);
  }

  /** The OK of a task that has started and waits for it. */
  async mergeTask(actor: string | null, name: string, slug: string): Promise<BacklogItemsPart> {
    const { who, backlog } = await this.support.owned(actor, name);
    const task = this.moves.find(await this.backlogs.tasks(backlog.id as number), slug);
    checkNotSettled(task);
    if (!isStarted(task) || task.mergeOk) throw new ConflictException(`${slug} is not waiting for your OK to merge`);
    const change = await this.support.change(undefined, name, async (writers) => {
      await writers.saveTask({ ...task, mergeOk: true });
      await this.support.record(writers, backlog.id as number, who, 'merge task', { task: slug });
    });
    return outcome<undefined>(this.queries, change);
  }

  /** Run now is the owner's, also in an active milestone, and starts as soon as its depends are merged, whatever main's state. */
  async runTaskNow(actor: string | null, name: string, slug: string): Promise<BacklogItemsPart> {
    const { who, backlog } = await this.support.owned(actor, name);
    const task = this.moves.find(await this.backlogs.tasks(backlog.id as number), slug);
    checkNotStartedForChange(task);
    checkNotSettled(task);
    checkRunnable({ ...task, runNow: true }, backlog.readOnly);
    const change = await this.support.change(undefined, name, async (writers) => {
      await writers.saveTask({ ...task, runNow: true });
      await this.support.record(writers, backlog.id as number, who, 'run task now', { task: slug });
    });
    return outcome<undefined>(this.queries, change);
  }

  /** A backlog item is a task with no milestone: a title and a description until it is planned. */
  async addItem<Context extends PlannerContext | undefined = undefined>(
    actor: string | null,
    name: string,
    body: AddItemBody,
    context?: Context,
  ): Promise<Outcome<Context>> {
    const who = this.support.person(actor);
    const backlog = await this.support.load(name, context);
    const existing = await this.support.reads(context).tasks(backlog.id as number);
    const [slug] = checkNewSlugs(
      [body.id],
      existing.map((task) => task.slug),
    );
    const last = existing.reduce((top, task) => Math.max(top, task.position), 0);
    const [key] = await this.keysOf([slug]);
    const item = this.newTask(backlog, slug, key, { ...body, milestone: null }, last + 1, []);
    const change = await this.support.change(context, name, async (writers) => {
      await writers.saveTask(item);
      await this.support.record(writers, backlog.id as number, who, 'add item', { task: slug }, context);
    });
    return outcome(this.queries, change, context);
  }

  moveItem<Context extends PlannerContext | undefined = undefined>(
    actor: string | null,
    name: string,
    slug: string,
    body: MoveItemBody,
    context?: Context,
  ): Promise<Outcome<Context>> {
    return this.moves.moveItem(actor, name, slug, body, context);
  }

  dropItem<Context extends PlannerContext | undefined = undefined>(
    actor: string | null,
    name: string,
    slug: string,
    context?: Context,
  ): Promise<Outcome<Context>> {
    return this.remove(actor, name, slug, 'drop item', context);
  }

  private async remove<Context extends PlannerContext | undefined>(
    actor: string | null,
    name: string,
    slug: string,
    action: string,
    context?: Context,
    expectedRevision?: number,
  ): Promise<Outcome<Context>> {
    const who = this.support.person(actor);
    const backlog = await this.support.load(name, context);
    const task = this.moves.find(await this.support.reads(context).tasks(backlog.id as number), slug);
    checkNotStartedForDelete(task);
    const change = await this.support.change(context, name, async (writers) => {
      await claimOrRefuse(writers, task, expectedRevision ?? task.revision ?? 0);
      await writers.deleteTasks([task.id as number]);
      await this.support.record(writers, backlog.id as number, who, action, { task: slug }, context);
    });
    await this.support.afterCommit(context, [() => this.attachments.removeAll(task)]);
    return outcome(this.queries, change, context);
  }

  /** The run key of each new task: its slug and the time in base 36, as the backlog has always keyed its runs. */
  private keysOf(slugs: string[]): Promise<string[]> {
    return Promise.all(slugs.map((slug) => this.backlogs.freeKey(`${slug}-${this.clock.now().toString(36)}`)));
  }

  private newTask(
    backlog: Backlog,
    slug: string,
    key: string,
    body: Partial<AddTaskBody>,
    position: number,
    milestones: Milestone[],
  ): BacklogTaskRecord {
    return {
      key,
      attachmentsOwner: taskFilesKey(backlog.id as number),
      backlogId: backlog.id as number,
      milestoneId: this.moves.milestoneId(milestones, body.milestone),
      slug,
      title: body.title as string,
      description: body.description as string,
      repositories: body.repositories ?? [],
      depends: body.depends ?? [],
      files: body.files ?? [],
      proof: body.proof ?? [],
      attachments: [],
      manual: body.manual ?? false,
      fixesMain: body.fixesMain ?? null,
      tunesChecks: body.tunesChecks ?? null,
      status: 'waiting',
      runKey: null,
      runState: null,
      note: '',
      runNow: false,
      mergeOk: false,
      merged: {},
      madeBy: 'person',
      position,
      createdAt: this.clock.iso(),
    };
  }
}
