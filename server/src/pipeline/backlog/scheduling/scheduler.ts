import type { OnModuleDestroy } from '@nestjs/common';
import { Injectable, Logger } from '@nestjs/common';
import { AppConfig } from '../../../config/env/env';
import { markedInterval } from '../../../core/output/entered-marks';
import { Clock } from '../../../core/clock';
import { BacklogRepository, type BacklogTaskRecord } from '../../../history/backlog/backlog.repository';
import { BacklogChatRepository } from '../../../history/backlog/chat.repository';
import { backlogTaskKey } from '../../../history/backlog/task-key';
import { RunRepository } from '../../../history/runs/run.repository';
import { taskRunState } from '../../../steps/shared/subtasks/task-run-state';
import type { TaskRunState } from '../../../contract/steps/subtask';
import { RepositoryHost } from '../../../steps/shared/git-work/repository-host';
import { BacklogEvents } from '../events';
import { BacklogMerge } from '../main/merge';
import { EpicMainMoves } from '../main/epic-main-moves';
import { OneActiveMilestone } from './one-active-milestone';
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
  mainWait,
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
  /** Tasks whose stored key the server does not know: the start never arrived. */
  restarts: BacklogTask[];
}

/**
 * On the server's tick, merges the done tasks of the backlogs, then starts the ready ones: the epic's rules for what is ready, a green main of every
 * repository a task touches, and at most `BACKLOG_PARALLEL` tasks started and not merged on the whole server.
 * One pass at a time; a call that comes while a pass works joins it.
 */
@Injectable()
export class BacklogScheduler implements OnModuleDestroy {
  private readonly logger = new Logger(BacklogScheduler.name);
  private timer: NodeJS.Timeout | null = null;
  private pass: Promise<void> | null = null;
  /** The backlog that got the last place, so the next place goes to the backlog after it. */
  private lastServed: number | null = null;
  private readonly listeners = new Set<() => void | Promise<void>>();

  constructor(
    private readonly backlogs: BacklogRepository,
    private readonly runs: RunRepository,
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
    private readonly oneActive: OneActiveMilestone,
  ) {}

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
        this.tick().catch((error: unknown) => {
          this.logger.warn(`backlog pass failed: ${error instanceof Error ? error.message : String(error)}`);
        });
      },
      this.config.env.RECONCILE_MS,
    );
  }

  /** Stops the timer and waits for the pass that runs, so nothing reads the database after it closes. */
  async onModuleDestroy(): Promise<void> {
    this.stop();
    await this.pass?.catch(() => undefined);
  }

  private stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  tick(): Promise<void> {
    if (this.pass) return this.pass;
    const pass: Promise<void> = this.run().finally(() => {
      if (this.pass === pass) this.pass = null;
    });
    this.pass = pass;
    return pass;
  }

  private async run(): Promise<void> {
    const backlogs = await this.backlogs.listBacklogs();
    if (backlogs.length === 0) return;
    await this.oneActive.run(backlogs);
    await this.taskRun.endSkipped();
    const mains = new Map<string, MainReading>();
    await this.merge.run(backlogs, mains);
    await this.events.observe(backlogs, mains);
    await this.epicMoves.run(backlogs, mains);
    await this.mainWake.run(backlogs, mains);
    await this.notify();
    const passes: BacklogPass[] = [];
    for (const backlog of backlogs) passes.push(await this.read(backlog));
    const open = passes.filter((pass) => !pass.paused);
    for (const pass of open) {
      pass.queue = candidates(pass.tasks);
      await readMains(this.host, repositoriesOf([...pass.queue, ...pass.restarts]), pass.owner, mains);
      pass.queue = pass.queue.filter((task) => mainWait(task, pass.tasks, mains) === null);
    }
    const started = await this.backlogs.startedUnmergedCount();
    const free = Math.max(0, this.config.env.BACKLOG_PARALLEL - started);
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
      const mine = chosen.get(pass.id) ?? [];
      await this.say(pass, mains, mine, started + taken);
      for (const task of pass.restarts) {
        if (mainWait(task, pass.tasks, mains) === null) await this.start(pass, task, task.runKey as string);
      }
      for (const task of mine) await this.start(pass, task, `${task.id}-${this.clock.now().toString(36)}`);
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

  /** The backlog's tasks, with the shown status of each one's run stored when it changed. */
  private async read(backlog: { id?: number; owner: string; paused: boolean }): Promise<BacklogPass> {
    const id = backlog.id as number;
    const [stored, milestones] = [await this.backlogs.tasks(id), await this.backlogs.milestones(id)];
    const active = new Set(milestones.filter((milestone) => milestone.status === 'active').map((m) => m.id as number));
    const facts = new Map<string, TaskRunState>();
    for (const record of stored) {
      const run = record.runKey === null ? null : await this.runs.findRun(record.runKey);
      if (record.runKey !== null && run) facts.set(record.runKey, taskRunState(run));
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
      restarts: [],
    };
    for (const task of tasks) {
      await this.update(pass, task.id, { status: task.status });
    }
    pass.restarts = tasks.filter(
      (task) => task.runKey !== null && !facts.has(task.runKey) && task.status === 'waiting',
    );
    return pass;
  }

  /** Stores what changed on a task. */
  private async update(pass: BacklogPass, slug: string, patch: Partial<BacklogTaskRecord>): Promise<void> {
    const record = pass.records.get(slug) as BacklogTaskRecord;
    if (!Object.entries(patch).some(([field, value]) => record[field as keyof BacklogTaskRecord] !== value)) return;
    pass.records.set(slug, await this.backlogs.saveTask({ ...record, ...patch }));
  }

  /** What each waiting task of the backlog waits for. A ready task that took no place waits for one. A task whose run is known keeps the note the merge wrote; one whose start never arrived waits only for a green main. */
  private async say(
    pass: BacklogPass,
    mains: Map<string, MainReading>,
    chosen: BacklogTask[],
    started: number,
  ): Promise<void> {
    const taken = new Set(chosen.map((task) => task.id));
    for (const task of pass.tasks) {
      if (task.runKey !== null && !pass.restarts.includes(task)) continue;
      const lost = task.runKey !== null;
      const waiting = lost || (task.mayStart && task.status === 'waiting');
      const note = !waiting
        ? ''
        : lost
          ? (mainWait(task, pass.tasks, mains) ?? '')
          : (filesWait(task) ??
            dependencyWait(task, pass.tasks) ??
            mainWait(task, pass.tasks, mains) ??
            (taken.has(task.id) ? '' : placeWait(started)));
      await this.update(pass, task.id, { note });
    }
  }

  /** Saves the key of the run, then starts it, and keeps the key the server opened when it differs. A start that throws keeps the first key, so the next tick asks the server whether it arrived. */
  private async start(pass: BacklogPass, task: BacklogTask, key: string): Promise<void> {
    const record = pass.records.get(task.id) as BacklogTaskRecord;
    await this.update(pass, task.id, { runKey: key });
    try {
      const opened = await this.port.start({
        key,
        prompt: task.description,
        projects: task.repositories,
        owner: pass.owner,
        from: backlogTaskKey(record.id as number),
        files: record.attachments.map(({ name }) => name),
      });
      await this.update(pass, task.id, { runKey: opened });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      await this.update(pass, task.id, { note: `could not start: ${reason}; next try on the next tick` });
    }
  }
}
