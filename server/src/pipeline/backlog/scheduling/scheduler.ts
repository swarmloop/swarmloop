import type { OnModuleDestroy } from '@nestjs/common';
import { Injectable, Logger } from '@nestjs/common';
import { AppConfig } from '../../../config/env/env';
import { markedInterval } from '../../../core/output/entered-marks';
import { Clock } from '../../../core/clock';
import { backgroundWork } from '../../../core/runtime/background-work';
import { passRegister, type RegisteredPass } from '../../../core/runtime/pass-register';
import { BacklogRepository, type BacklogTaskRecord } from '../../../history/backlog/backlog.repository';
import { BacklogChatRepository } from '../../../history/backlog/chat.repository';
import type { BacklogRecord } from '../../../history/backlog/writers';
import type { RunEntity } from '../../../history/entities';
import { taskRunState } from '../../../steps/shared/subtasks/task-run-state';
import { placeWaitNote, settled, type TaskRunState } from '../../../contract/steps/subtask';
import { RepositoryHost } from '../../../steps/shared/git-work/repository-host';
import { BacklogEvents } from '../events';
import { ChecksReportPass } from '../checks-report/report-pass';
import { BacklogMerge } from '../main/queue/merge';
import { EpicMainMoves } from '../main/epic-main-moves';
import { PersonBlockHold } from '../main/person-block-hold';
import { EpicFiles } from './epic-files';
import { OneActiveMilestone } from './one-active-milestone';
import { BacklogPassHealth } from './pass-health';
import { MainWaitWake } from '../main/wait-wake';
import { TaskRunSkip } from '../actions/task-run-skip';
import { BacklogStartPort } from './start-port';
import { readMains } from '../main/readings';
import { PassState, type PassRepositories } from './tick/pass-state';
import { DocumentRepository } from '../../../history/documents/document.repository';
import type { PlaceGrant } from '../../../steps/shared/epics/epic-places';
import { PlaceKeeper } from '../../places/place-keeper';
import { BacklogDeletes } from '../actions/backlog-deletes';
import { backlogTurn, orderEntries, type PlaceEntry, type PlaceOffer } from '../../places/place-line';
import {
  backlogTasks,
  candidates,
  dependencyWait,
  filesWait,
  startWait,
  repositoriesOf,
  type BacklogTask,
  type MainReading,
} from './task-readiness';

/** One backlog in a pass: its tasks as read now, and the records as they are stored. */
interface BacklogPass {
  id: number;
  name: string;
  owner: string;
  paused: boolean;
  records: Map<string, BacklogTaskRecord>;
  /** The run row of each task as the pass read it, by slug. */
  rows: Map<string, RunEntity>;
  /** The number of each milestone, by id, for the live change of a note. */
  milestoneNumbers: Map<number, number>;
  tasks: BacklogTask[];
  /** The tasks that may start now after the main of their repositories was read, in the order the place keeper serves them. */
  queue: BacklogTask[];
}

/**
 * On the server's tick, merges the done tasks of the backlogs, then starts the ready ones: the epic's rules for what is ready, whatever main's CI
 * reads in the repositories a task touches, and as many tasks of a backlog as the place keeper gives it places for.
 * One pass at a time; a call that comes while a pass works joins it, and a wake of the keeper that comes while a pass works makes one more pass after it.
 */
@Injectable()
export class BacklogScheduler implements OnModuleDestroy {
  private readonly logger = new Logger(BacklogScheduler.name);
  private timer: NodeJS.Timeout | null = null;
  private pass: Promise<void> | null = null;
  private again = false;
  private stopped = false;
  private readonly work = backgroundWork.owner('BacklogScheduler');
  private readonly registered: RegisteredPass;
  private get repositories(): PassRepositories {
    return { backlogs: this.backlogs, documents: this.documents };
  }

  private readonly listeners = new Set<() => void | Promise<void>>();

  constructor(
    private readonly backlogs: BacklogRepository,
    private readonly host: RepositoryHost,
    private readonly merge: BacklogMerge,
    private readonly events: BacklogEvents,
    private readonly port: BacklogStartPort,
    private readonly config: AppConfig,
    private readonly clock: Clock,
    private readonly chat: BacklogChatRepository,
    private readonly epicMoves: EpicMainMoves,
    private readonly taskRun: TaskRunSkip,
    private readonly mainWake: MainWaitWake,
    private readonly personBlocks: PersonBlockHold,
    private readonly oneActive: OneActiveMilestone,
    private readonly epicFiles: EpicFiles,
    private readonly health: BacklogPassHealth,
    private readonly checksReports: ChecksReportPass,
    private readonly documents: DocumentRepository,
    private readonly keeper: PlaceKeeper,
    private readonly deletes: BacklogDeletes,
  ) {
    // tick() recorded and logged a failure of the pass.
    this.registered = passRegister.register({ name: 'backlog pass', run: () => this.tick().catch(() => undefined) });
    this.keeper.onBacklogWake(() => this.wake());
  }

  /** Calls `listener` at the end of each events pass, before tasks are chosen. Returns the way to stop. */
  afterEvents(listener: () => void | Promise<void>): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  schedule(): void {
    this.stop();
    this.timer = markedInterval(
      'backlog pass',
      () => {
        void this.registered.run();
      },
      this.config.env.RECONCILE_MS,
    );
  }

  /** Stops the timer and waits for the pass that runs, so nothing reads the database after it closes. */
  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    this.stop();
    this.registered.forget();
    await this.work.settled();
  }

  private stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  tick(): Promise<void> {
    if (this.pass) return this.pass;
    const pass: Promise<void> = this.work.track(
      this.recorded().finally(() => {
        if (this.pass === pass) this.pass = null;
        this.passAgain();
      }),
    );
    this.pass = pass;
    return pass;
  }

  /** The keeper kept a place for a backlog: a pass runs now, or right after the one that runs, so the place is used at once. */
  private wake(): void {
    if (this.stopped) return;
    if (this.pass) this.again = true;
    else void this.work.track(this.registered.run());
  }

  /** One more pass for the wake that came while the last pass worked. */
  private passAgain(): void {
    if (!this.again) return;
    this.again = false;
    if (!this.stopped) void this.work.track(this.registered.run());
  }

  /** A pass that works clears the failure; one that fails records it and throws again. */
  private async recorded(): Promise<void> {
    try {
      await this.run();
    } catch (error) {
      this.health.failed(error);
      throw error;
    }
    this.health.succeeded();
  }

  private async run(): Promise<void> {
    const start = await PassState.read(this.repositories);
    this.deletes.resume(start.deleting());
    const freed = emptyOffers(start.deleting());
    if (start.backlogs().length === 0) {
      if (freed.length > 0) await this.keeper.take(freed);
      return;
    }
    await this.oneActive.run(start);
    await this.taskRun.endSkipped(start);
    const mains = new Map<string, MainReading>();
    await this.merge.run(start, mains);
    await this.events.observe(start, mains);
    await this.checksReports.run(start.backlogs());
    await this.epicFiles.run(start);
    await this.personBlocks.run(start);
    await this.epicMoves.run(start, mains);
    // What the merges and the moves changed is read again, only for the backlogs they changed.
    const state = await start.reread(this.repositories);
    await this.mainWake.run(state, mains);
    await this.notify();
    const unread = await this.unhandledMerged(state);
    const passes = state.backlogs().map((backlog) => this.read(backlog, state, unread.get(backlog.id as number)));
    const open = passes.filter((pass) => !pass.paused);
    for (const pass of open) {
      pass.queue = candidates(pass.tasks);
      await readMains(this.host, repositoriesOf(pass.queue), pass.owner, mains);
      pass.queue = this.inKeeperOrder(
        pass,
        pass.queue.filter((task) => startWait(task, pass.tasks) === null),
      );
    }
    // A paused backlog offers nothing, so its entries leave the line.
    const grants = await this.keeper.take([...passes.map((pass) => this.offerOf(pass)), ...freed]);
    const unserved = new Map(open.map((pass) => [pass, grants.get(backlogTurn(pass.id)) as PlaceGrant]));
    try {
      for (const [pass, grant] of unserved) {
        unserved.delete(pass);
        await this.serve(pass, grant, mains);
      }
    } finally {
      // A backlog whose turn never came because an earlier one failed gives its kept places back too.
      for (const [pass, grant] of unserved) await this.giveBack(pass, grant);
    }
  }

  private async giveBack(pass: BacklogPass, grant: PlaceGrant): Promise<void> {
    if (grant.places > 0) await this.keeper.release(backlogTurn(pass.id), grant.places);
  }

  private entryOf(pass: BacklogPass, task: BacklogTask): PlaceEntry {
    const { position } = pass.records.get(task.id) as BacklogTaskRecord;
    return { id: task.id, position, order: 0, runNow: task.runNow };
  }

  /** The tasks in the order the keeper serves them: a run-now task first, then by position. */
  private inKeeperOrder(pass: BacklogPass, queue: BacklogTask[]): BacklogTask[] {
    const byId = new Map(queue.map((task) => [task.id, task]));
    return orderEntries(queue.map((task) => this.entryOf(pass, task))).map(
      (entry) => byId.get(entry.id) as BacklogTask,
    );
  }

  private offerOf(pass: BacklogPass): PlaceOffer {
    const source = backlogTurn(pass.id);
    return { source, turn: source, entries: pass.queue.map((task) => this.entryOf(pass, task)) };
  }

  /** Starts the first tasks of the queue the keeper kept places for, then gives the kept places back. */
  private async serve(pass: BacklogPass, grant: PlaceGrant, mains: ReadonlyMap<string, MainReading>): Promise<void> {
    const mine = pass.queue.slice(0, grant.places);
    try {
      const notes = this.notesOf(pass, mine, grant.held);
      if (notes.length === 0 && mine.length === 0) return;
      // The pass read this backlog before its merges and moves: a pause since then starts nothing and says nothing.
      if (!(await this.backlogs.isOpen(pass.id))) return;
      await this.update(pass, notes);
      for (const task of mine) await this.start(pass, task, mains);
    } finally {
      await this.giveBack(pass, grant);
    }
  }

  /** A listener that fails never stops the pass. */
  private async notify(): Promise<void> {
    for (const listener of this.listeners) {
      try {
        await listener();
      } catch (error) {
        this.logger.warn(`backlog listener failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }

  /** The slugs of the merged tasks no finished planner turn has handled, by backlog: the pass reads no merged task of its own, the events say which are left. */
  private unhandledMerged(state: PassState): Promise<Map<number, string[]>> {
    return this.chat.unhandledMergedSlugsOf(state.backlogs().map((backlog) => backlog.id as number));
  }

  /** The backlog's tasks as their runs show them. */
  private read(
    backlog: { id?: number; name: string; owner: string; paused: boolean; readOnly: string[] },
    state: PassState,
    unread: readonly string[] = [],
  ): BacklogPass {
    const id = backlog.id as number;
    const stored = state.tasksOf(id);
    const runs = state.runsOf(id);
    const active = new Set(
      state
        .milestonesOf(id)
        .filter((milestone) => milestone.status === 'active')
        .map((m) => m.id as number),
    );
    const facts = new Map<string, TaskRunState>();
    // A merged or skipped task keeps its stored status, so its run is not read for its state.
    for (const record of stored.filter((task) => !settled(task))) {
      const run = record.runKey === null ? undefined : runs.runOf(record.runKey);
      if (run) facts.set(record.runKey as string, taskRunState(run));
    }
    const tasks = backlogTasks(stored, active, facts, new Set(unread), backlog.readOnly);
    const records = new Map(stored.map((record) => [record.slug, record]));
    const rows = new Map(state.rowsOf(id).map((row) => [row.taskId as string, row]));
    const milestoneNumbers = new Map(
      state.milestonesOf(id).map((milestone) => [milestone.id as number, milestone.number]),
    );
    return {
      id,
      name: backlog.name,
      owner: backlog.owner,
      paused: backlog.paused,
      records,
      rows,
      milestoneNumbers,
      tasks,
      queue: [],
    };
  }

  /**
   * Stores the notes of a backlog's tasks, each as the one conditional write of `BacklogWriters.writeNote` over the run
   * row the pass holds, all in one transaction. A write changes only the note, and only while the row is still as the
   * pass read it: a skip, an edit, a start or a note another writer wrote since then wins, and the note is tried again
   * by the next pass. The pass reads no task, backlog or milestone again for it.
   */
  private async update(
    pass: BacklogPass,
    notes: [string, string][],
    rows: ReadonlyMap<string, RunEntity> = pass.rows,
  ): Promise<void> {
    const written = await this.backlogs.transaction(async (writers) => {
      const done: [string, string][] = [];
      for (const [slug, note] of notes) {
        const row = rows.get(slug);
        const milestone = (row?.milestoneId && pass.milestoneNumbers.get(row.milestoneId)) || null;
        if (row && (await writers.writeNote(row, note, { backlog: pass.name, milestone }))) done.push([slug, note]);
      }
      return done;
    });
    for (const [slug, note] of written)
      pass.records.set(slug, { ...(pass.records.get(slug) as BacklogTaskRecord), note });
  }

  /**
   * Writes the note of a start that did not arrive. The start may have changed the run, so its row is read as the start
   * left it, once for this failed start, and the note is written over it, planned or not, while the task has the
   * revision the pass read.
   */
  private async noteFailedStart(pass: BacklogPass, slug: string, note: string): Promise<void> {
    const fresh = await this.backlogs.taskRun(pass.id, slug);
    if (fresh && fresh.run.taskRevision === pass.records.get(slug)?.revision) {
      await this.update(pass, [[slug, note]], new Map([[slug, fresh.run]]));
    }
  }

  /**
   * What each planned task of the backlog waits for, as the note its run's wait shows, for the notes that changed. A
   * ready task that took no place waits for one.
   */
  private notesOf(pass: BacklogPass, chosen: BacklogTask[], held: number): [string, string][] {
    const taken = new Set(chosen.map((task) => task.id));
    const notes: [string, string][] = [];
    for (const task of pass.tasks) {
      if (task.runKey !== null) continue;
      const note =
        task.mayStart && task.status === 'waiting'
          ? (filesWait(task) ??
            dependencyWait(task, pass.tasks) ??
            startWait(task, pass.tasks) ??
            (taken.has(task.id) ? '' : placeWaitNote(held)))
          : '';
      if ((pass.records.get(task.id) as BacklogTaskRecord).note !== note) notes.push([task.id, note]);
    }
    return notes;
  }

  /**
   * Starts the planned run of the task. A start that throws leaves the run planned, and the next tick tries again. A
   * start that finds the backlog paused leaves it planned and writes nothing: the pause is no failure.
   */
  private async start(pass: BacklogPass, task: BacklogTask, mains: ReadonlyMap<string, MainReading>): Promise<void> {
    const record = pass.records.get(task.id) as BacklogTaskRecord;
    try {
      await this.port.start({
        key: record.key,
        revision: record.revision ?? 0,
        title: record.title,
        prompt: record.description,
        projects: record.repositories,
        owner: pass.owner,
        from: record.attachmentsOwner ?? record.key,
        files: record.attachments.map(({ name }) => name),
        mains: record.repositories.map((repository) => ({
          repository,
          state: mains.get(repository)?.state ?? 'unreadable',
        })),
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      await this.noteFailedStart(pass, task.id, `could not start: ${reason}; next try on the next tick`);
    }
  }
}

/** A backlog being deleted offers no entry, so the places it held and its line entries go back to the other backlogs. */
function emptyOffers(deleting: BacklogRecord[]): PlaceOffer[] {
  return deleting.map((backlog) => {
    const source = backlogTurn(backlog.id as number);
    return { source, turn: source, entries: [] };
  });
}
