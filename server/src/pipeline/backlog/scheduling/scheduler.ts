import type { OnModuleDestroy } from '@nestjs/common';
import { Injectable, Logger } from '@nestjs/common';
import { AppConfig } from '../../../config/env/env';
import { markedInterval } from '../../../core/output/entered-marks';
import { Clock } from '../../../core/clock';
import { backgroundWork } from '../../../core/runtime/background-work';
import { passRegister, type RegisteredPass } from '../../../core/runtime/pass-register';
import { BacklogRepository, type BacklogTaskRecord } from '../../../history/backlog/backlog.repository';
import { BacklogChatRepository } from '../../../history/backlog/chat.repository';
import { taskRunState } from '../../../steps/shared/subtasks/task-run-state';
import { settled, type TaskRunState } from '../../../contract/steps/subtask';
import { RepositoryHost } from '../../../steps/shared/git-work/repository-host';
import { BacklogEvents } from '../events';
import { BacklogMerge } from '../main/merge';
import { EpicMainMoves } from '../main/epic-main-moves';
import { PersonBlockHold } from '../main/person-block-hold';
import { EpicFiles } from './epic-files';
import { OneActiveMilestone } from './one-active-milestone';
import { BacklogPassHealth } from './pass-health';
import { MainWaitWake } from '../main/wait-wake';
import { TaskRunSkip } from '../actions/task-run-skip';
import { BacklogStartPort } from './start-port';
import { readMains } from '../main/readings';
import { handPlaces } from './place-turns';
import {
  backlogTasks,
  candidates,
  dependencyWait,
  filesWait,
  startWait,
  placeWait,
  repositoriesOf,
  type BacklogTask,
  type MainReading,
} from './task-readiness';

/** One backlog in a pass: its tasks as read now, and the records as they are stored. */
interface BacklogPass {
  id: number;
  owner: string;
  paused: boolean;
  records: Map<string, BacklogTaskRecord>;
  tasks: BacklogTask[];
  /** The tasks that may start now, in plan order, after the main of their repositories was read. */
  queue: BacklogTask[];
}

/**
 * On the server's tick, merges the done tasks of the backlogs, then starts the ready ones: the epic's rules for what is ready, whatever main's CI
 * reads in the repositories a task touches, and at most `BACKLOG_PARALLEL` tasks holding a place on the whole server: a task holds one
 * while its run or a subtask of it is working.
 * One pass at a time; a call that comes while a pass works joins it.
 */
@Injectable()
export class BacklogScheduler implements OnModuleDestroy {
  private readonly logger = new Logger(BacklogScheduler.name);
  private timer: NodeJS.Timeout | null = null;
  private pass: Promise<void> | null = null;
  private readonly work = backgroundWork.owner('BacklogScheduler');
  /** The backlog that got the last place, so the next place goes to the backlog after it. */
  private lastServed: number | null = null;
  private readonly registered: RegisteredPass;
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
  ) {
    // tick() recorded and logged a failure of the pass.
    this.registered = passRegister.register({ name: 'backlog pass', run: () => this.tick().catch(() => undefined) });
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
      }),
    );
    this.pass = pass;
    return pass;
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
    const backlogs = await this.backlogs.listBacklogs();
    if (backlogs.length === 0) return;
    await this.oneActive.run(backlogs);
    await this.taskRun.endSkipped();
    const mains = new Map<string, MainReading>();
    await this.merge.run(backlogs, mains);
    await this.events.observe(backlogs, mains);
    await this.epicFiles.run(backlogs);
    await this.personBlocks.run(backlogs);
    await this.epicMoves.run(backlogs, mains);
    await this.mainWake.run(backlogs, mains);
    await this.notify();
    const passes: BacklogPass[] = [];
    for (const backlog of backlogs) passes.push(await this.read(backlog));
    const open = passes.filter((pass) => !pass.paused);
    for (const pass of open) {
      pass.queue = candidates(pass.tasks);
      await readMains(this.host, repositoriesOf(pass.queue), pass.owner, mains);
      pass.queue = pass.queue.filter((task) => startWait(task, pass.tasks) === null);
    }
    const held = await this.backlogs.heldPlaces();
    const free = Math.max(0, this.config.env.BACKLOG_PARALLEL - held);
    const queues = new Map(open.map((pass) => [pass.id, pass.queue]));
    const { chosen, last } = handPlaces(
      queues,
      passes.map((pass) => pass.id),
      this.lastServed,
      free,
    );
    this.lastServed = last;
    const taken = [...chosen.values()].reduce((sum, tasks) => sum + tasks.length, 0);
    for (const pass of open) {
      // The pass read this backlog before its merges and moves: a pause since then starts nothing and says nothing.
      if (!(await this.backlogs.isOpen(pass.id))) continue;
      const mine = chosen.get(pass.id) ?? [];
      await this.say(pass, mine, held + taken);
      for (const task of mine) await this.start(pass, task, mains);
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

  /** The backlog's tasks as their runs show them. */
  private async read(backlog: { id?: number; owner: string; paused: boolean }): Promise<BacklogPass> {
    const id = backlog.id as number;
    const [{ tasks: stored, runs }, milestones] = [
      await this.backlogs.taskRuns(id),
      await this.backlogs.milestones(id),
    ];
    const active = new Set(milestones.filter((milestone) => milestone.status === 'active').map((m) => m.id as number));
    const facts = new Map<string, TaskRunState>();
    // A merged or skipped task keeps its stored status, so its run is not read for its state.
    for (const record of stored.filter((task) => !settled(task))) {
      const run = record.runKey === null ? undefined : runs.get(record.runKey);
      if (run) facts.set(record.runKey as string, taskRunState(run));
    }
    const unread = stored.some((record) => record.status === 'merged') ? await this.chat.unhandledMergedSlugs(id) : [];
    const tasks = backlogTasks(stored, active, facts, new Set(unread));
    const records = new Map(stored.map((record) => [record.slug, record]));
    const pass: BacklogPass = {
      id,
      owner: backlog.owner,
      paused: backlog.paused,
      records,
      tasks,
      queue: [],
    };
    return pass;
  }

  /** Stores what changed on a task. */
  private async update(pass: BacklogPass, slug: string, patch: Partial<BacklogTaskRecord>): Promise<void> {
    const record = pass.records.get(slug) as BacklogTaskRecord;
    if (!Object.entries(patch).some(([field, value]) => record[field as keyof BacklogTaskRecord] !== value)) return;
    pass.records.set(slug, await this.backlogs.saveTask({ ...record, ...patch }));
  }

  /** What each planned task of the backlog waits for, written as its run's wait. A ready task that took no place waits for one. */
  private async say(pass: BacklogPass, chosen: BacklogTask[], held: number): Promise<void> {
    const taken = new Set(chosen.map((task) => task.id));
    for (const task of pass.tasks) {
      if (task.runKey !== null) continue;
      const note =
        task.mayStart && task.status === 'waiting'
          ? (filesWait(task) ??
            dependencyWait(task, pass.tasks) ??
            startWait(task, pass.tasks) ??
            (taken.has(task.id) ? '' : placeWait(held)))
          : '';
      await this.update(pass, task.id, { note });
    }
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
      await this.update(pass, task.id, { note: `could not start: ${reason}; next try on the next tick` });
    }
  }
}
