import { Injectable } from '@nestjs/common';
import type { BacklogItemsPart } from '../../../contract/backlog/chat';
import type {
  AddItemBody,
  AddRepositoryBody,
  AddRequirementsBody,
  AddTaskBody,
  ChangeTaskBody,
  CloseRequirementBody,
  CreateBacklogBody,
  MoveItemBody,
  MoveMilestoneBody,
  ProposeMilestoneBody,
  RecordDecisionBody,
  RepositoryAccessBody,
} from '../../../contract/commands/backlog-actions';
import { Clock } from '../../../core/clock';
import {
  addItemBody,
  addRepositoryBody,
  addRequirementsBody,
  addTasksBody,
  changeTaskBody,
  closeRequirementBody,
  createBacklogBody,
  moveItemBody,
  moveMilestoneBody,
  proposeMilestoneBody,
  recordDecisionBody,
  repositoryAccessBody,
} from '../../../core/input/backlog-inputs';
import { checkInput } from '../../../core/input/check-input';
import { BacklogActionSupport, outcome, type Outcome, type PlannerContext } from './action-support';
import { BacklogQueries } from '../queries';
import { MilestoneDeletes } from './milestone-deletes';
import { BacklogDeletes } from './backlog-deletes';
import { MilestoneMoves } from './milestone-moves';
import { BacklogRequirementActions } from './requirement-actions';
import { BacklogScopeActions } from './scope-actions';
import { BacklogTaskActions } from './task-actions';
import { checkTransition, checkWorkDone } from '../scheduling/rules';

/** The only writer of backlogs: it validates, writes in one transaction and records who did it and when. */
@Injectable()
export class BacklogActions {
  constructor(
    private readonly queries: BacklogQueries,
    private readonly clock: Clock,
    private readonly support: BacklogActionSupport,
    private readonly scope: BacklogScopeActions,
    private readonly taskActions: BacklogTaskActions,
    private readonly requirementActions: BacklogRequirementActions,
    private readonly milestoneMoves: MilestoneMoves,
    private readonly milestoneDeletes: MilestoneDeletes,
    private readonly backlogDeletes: BacklogDeletes,
  ) {}

  /** The owner's delete of a backlog: it answers once the mark is written; the removal follows in the passes. */
  deleteBacklog(actor: string | null, name: string): Promise<void> {
    return this.backlogDeletes.mark(actor, name);
  }

  async createBacklog(actor: string | null, body: CreateBacklogBody): Promise<BacklogItemsPart> {
    return this.scope.createBacklog(actor, checkInput<CreateBacklogBody>(createBacklogBody, body));
  }

  async proposeMilestone<Context extends PlannerContext | undefined = undefined>(
    actor: string | null,
    name: string,
    body: ProposeMilestoneBody,
    context?: Context,
  ): Promise<Outcome<Context>> {
    const { title, goal: given } = checkInput<ProposeMilestoneBody>(proposeMilestoneBody, body);
    const who = this.support.person(actor);
    const backlog = await this.support.load(name, context);
    const goal = given.trim();
    const change = await this.support.change(context, name, async (writers) => {
      const number = await writers.claimMilestoneNumber(backlog.id as number);
      await writers.saveMilestone({
        backlogId: backlog.id as number,
        number,
        title,
        goal,
        status: 'proposed',
        createdAt: this.clock.iso(),
      });
      await this.support.record(
        writers,
        backlog.id as number,
        who,
        'propose milestone',
        { milestone: `M${number}` },
        context,
      );
    });
    return outcome(this.queries, change, context);
  }

  /** Accepting is the owner's and the planner's, and only when the milestone's work is done; the milestone queued behind this one starts in the same write. */
  async acceptMilestone<Context extends PlannerContext | undefined = undefined>(
    actor: string | null,
    name: string,
    number: number,
    context?: Context,
  ): Promise<Outcome<Context>> {
    const { who, backlog } = await this.support.owned(actor, name, context);
    const milestones = await this.support.reads(context).milestones(backlog.id as number);
    const milestone = this.support.milestone(milestones, number);
    checkTransition(milestone.status, 'accepted');
    const reads = this.support.reads(context);
    const own = <Row extends { milestoneId: number | null }>(rows: Row[]) =>
      rows.filter((row) => row.milestoneId === milestone.id);
    checkWorkDone(
      number,
      own(await reads.tasks(backlog.id as number)),
      own(await reads.requirements(backlog.id as number)),
    );
    const next = milestones.find((other) => other.queuedAfterId === milestone.id && other.status === 'queued');
    const change = await this.support.change(context, name, async (writers) => {
      await writers.saveMilestone({ ...milestone, status: 'accepted' });
      if (next) await writers.saveMilestone({ ...next, status: 'active', queuedAfterId: null });
      await this.support.record(
        writers,
        backlog.id as number,
        who,
        'accept milestone',
        { milestone: `M${number}` },
        context,
      );
    });
    return outcome(this.queries, change, context);
  }

  async moveMilestone(
    actor: string | null,
    name: string,
    number: number,
    body: MoveMilestoneBody,
  ): Promise<BacklogItemsPart> {
    return this.milestoneMoves.moveMilestone(
      actor,
      name,
      number,
      checkInput<MoveMilestoneBody>(moveMilestoneBody, body),
    );
  }

  deleteMilestone<Context extends PlannerContext | undefined = undefined>(
    actor: string | null,
    name: string,
    number: number,
    context?: Context,
  ): Promise<Outcome<Context>> {
    return this.milestoneDeletes.deleteMilestone(actor, name, number, context);
  }

  /** Starts the milestone when none is active; while one is active it queues behind the end of the queue, by the rule Run backlog uses. */
  async runMilestone(actor: string | null, name: string, number: number): Promise<BacklogItemsPart> {
    return this.milestoneMoves.runMilestone(actor, name, number);
  }

  /** Queues every proposed milestone in number order: the first starts when none is active, the others wait behind it or behind the queue. */
  async runBacklog(actor: string | null, name: string): Promise<BacklogItemsPart> {
    return this.milestoneMoves.runBacklog(actor, name);
  }

  async addRequirements<Context extends PlannerContext | undefined = undefined>(
    actor: string | null,
    name: string,
    number: number,
    body: AddRequirementsBody,
    context?: Context,
  ): Promise<Outcome<Context>> {
    return this.requirementActions.addRequirements(
      actor,
      name,
      number,
      checkInput<AddRequirementsBody>(addRequirementsBody, body),
      context,
    );
  }

  pause<Context extends PlannerContext | undefined = undefined>(
    actor: string | null,
    name: string,
    context?: Context,
  ): Promise<Outcome<Context>> {
    return this.setPaused(actor, name, true, context);
  }

  unpause<Context extends PlannerContext | undefined = undefined>(
    actor: string | null,
    name: string,
    context?: Context,
  ): Promise<Outcome<Context>> {
    return this.setPaused(actor, name, false, context);
  }

  async addRepository(actor: string | null, name: string, body: AddRepositoryBody): Promise<BacklogItemsPart> {
    return this.scope.addRepository(actor, name, checkInput<AddRepositoryBody>(addRepositoryBody, body));
  }

  async setRepositoryAccess<Context extends PlannerContext | undefined = undefined>(
    actor: string | null,
    name: string,
    body: RepositoryAccessBody,
    context?: Context,
  ): Promise<Outcome<Context>> {
    return this.scope.setRepositoryAccess(
      actor,
      name,
      checkInput<RepositoryAccessBody>(repositoryAccessBody, body),
      context,
    );
  }

  async recordDecision<Context extends PlannerContext | undefined = undefined>(
    actor: string | null,
    name: string,
    body: RecordDecisionBody,
    context?: Context,
  ): Promise<Outcome<Context>> {
    const { text } = checkInput<RecordDecisionBody>(recordDecisionBody, body);
    const who = this.support.person(actor);
    const backlog = await this.support.load(name, context);
    const change = await this.support.change(context, name, async (writers) => {
      await writers.addDecision({
        backlogId: backlog.id as number,
        text,
        who,
        createdAt: this.clock.iso(),
        saidBy: context ? 'planner' : 'person',
      });
      await this.support.record(writers, backlog.id as number, who, 'record decision', {}, context);
    });
    return outcome(this.queries, change, context);
  }

  async closeRequirement<Context extends PlannerContext | undefined = undefined>(
    actor: string | null,
    name: string,
    ref: string,
    body: CloseRequirementBody,
    context?: Context,
  ): Promise<Outcome<Context>> {
    return this.requirementActions.closeRequirement(
      actor,
      name,
      ref,
      checkInput<CloseRequirementBody>(closeRequirementBody, body),
      context,
    );
  }

  async addTasks<Context extends PlannerContext | undefined = undefined>(
    actor: string | null,
    name: string,
    body: AddTaskBody[],
    context?: Context,
  ): Promise<Outcome<Context>> {
    return this.taskActions.addTasks(actor, name, checkInput<AddTaskBody[]>(addTasksBody, body), context);
  }

  async changeTask<Context extends PlannerContext | undefined = undefined>(
    actor: string | null,
    name: string,
    slug: string,
    body: ChangeTaskBody,
    context?: Context,
  ): Promise<Outcome<Context>> {
    return this.taskActions.changeTask(actor, name, slug, checkInput<ChangeTaskBody>(changeTaskBody, body), context);
  }

  deleteTask<Context extends PlannerContext | undefined = undefined>(
    actor: string | null,
    name: string,
    slug: string,
    context?: Context,
    expectedRevision?: number,
  ): Promise<Outcome<Context>> {
    return this.taskActions.deleteTask(actor, name, slug, context, expectedRevision);
  }

  skipTask<Context extends PlannerContext | undefined = undefined>(
    actor: string | null,
    name: string,
    slug: string,
    context?: Context,
  ): Promise<Outcome<Context>> {
    return this.taskActions.skipTask(actor, name, slug, context);
  }

  mergeTask(actor: string | null, name: string, slug: string): Promise<BacklogItemsPart> {
    return this.taskActions.mergeTask(actor, name, slug);
  }

  runTaskNow(actor: string | null, name: string, slug: string): Promise<BacklogItemsPart> {
    return this.taskActions.runTaskNow(actor, name, slug);
  }

  dropItem<Context extends PlannerContext | undefined = undefined>(
    actor: string | null,
    name: string,
    slug: string,
    context?: Context,
  ): Promise<Outcome<Context>> {
    return this.taskActions.dropItem(actor, name, slug, context);
  }

  async addItem<Context extends PlannerContext | undefined = undefined>(
    actor: string | null,
    name: string,
    body: AddItemBody,
    context?: Context,
  ): Promise<Outcome<Context>> {
    return this.taskActions.addItem(actor, name, checkInput<AddItemBody>(addItemBody, body), context);
  }

  async moveItem<Context extends PlannerContext | undefined = undefined>(
    actor: string | null,
    name: string,
    slug: string,
    body: MoveItemBody,
    context?: Context,
  ): Promise<Outcome<Context>> {
    return this.taskActions.moveItem(actor, name, slug, checkInput<MoveItemBody>(moveItemBody, body), context);
  }

  private async setPaused<Context extends PlannerContext | undefined>(
    actor: string | null,
    name: string,
    paused: boolean,
    context?: Context,
  ): Promise<Outcome<Context>> {
    const who = this.support.person(actor);
    const change = await this.support.change(context, name, async (writers) => {
      const backlog = await this.support.locked(writers, name);
      await writers.saveBacklog({ ...backlog, paused });
      await this.support.record(writers, backlog.id as number, who, paused ? 'pause' : 'unpause', {}, context);
    });
    return outcome(this.queries, change, context);
  }
}
