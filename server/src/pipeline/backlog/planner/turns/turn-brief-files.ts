import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { access, appendFile, chmod, mkdir, rm, writeFile } from 'fs/promises';
import { join } from 'path';
import { AppConfig } from '../../../../config/env/env';
import { sessionHome } from '../../../../history/accounts/session-group';
import { BacklogRepository, type BacklogTaskRecord } from '../../../../history/backlog/backlog.repository';
import { BacklogChatRepository } from '../../../../history/backlog/chat.repository';
import type { TaskWriteListener } from '../../../../history/backlog/task-writes';
import type { DecisionRecord } from '../../../../history/backlog/writers';
import { root } from '../../../../history/files/run-paths';
import { agentStateDir } from '../../../../sandbox/launch/launch';
import { plannerChatKey } from '../chat-key';
import { hasBriefFile, storedMessageText } from './turn-lines';

async function makeDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true });
  await chmod(dir, 0o755);
}

async function writeFileOf(file: string, text: string): Promise<void> {
  await writeFile(file, text);
  await chmod(file, 0o644);
}

/**
 * Keeps the files the planner chat reads from `/work/brief`: the brief of each task that has not started, the decision
 * lines that ended (`ended-decisions.md`), and the old decision lines still open (`old-decisions.md`, written once before
 * a turn). It hears each task and ended-decision write of `BacklogRepository` once it has committed and writes only what
 * that write changed. The writes of one backlog go one after another.
 */
@Injectable()
export class TurnBriefFiles implements TaskWriteListener, OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(TurnBriefFiles.name);
  private readonly queues = new Map<number, Promise<void>>();

  constructor(
    private readonly backlogs: BacklogRepository,
    private readonly chat: BacklogChatRepository,
    private readonly config: AppConfig,
  ) {}

  onModuleInit(): void {
    this.backlogs.registerListener(this);
  }

  async onModuleDestroy(): Promise<void> {
    await Promise.all(this.queues.values());
  }

  taskSaved(before: BacklogTaskRecord | null, after: BacklogTaskRecord): Promise<void> {
    return this.enqueue(after.backlogId, async () => {
      const had = before !== null && hasBriefFile(before);
      if (before && had && before.slug !== after.slug) await this.removeTask(before);
      if (!hasBriefFile(after)) return this.removeTask(after);
      if (!before || !had || before.slug !== after.slug || before.description !== after.description) {
        const tasks = join(this.dir(after.backlogId), 'tasks');
        await makeDir(tasks);
        await writeFileOf(join(tasks, `${after.slug}.md`), after.description);
      }
    });
  }

  taskDeleted(task: BacklogTaskRecord): Promise<void> {
    return this.enqueue(task.backlogId, () => this.removeTask(task));
  }

  /** Appends the lines one write ended to `ended-decisions.md`, each with its id, its text and why it ended. */
  decisionsEnded(records: DecisionRecord[]): Promise<void> {
    const [first] = records;
    if (!first) return Promise.resolve();
    return this.enqueue(first.backlogId, async () => {
      const dir = this.dir(first.backlogId);
      const file = join(dir, 'ended-decisions.md');
      const lines = records.map(
        (record) => `- #${record.id}: ${record.text} (ended: ${record.endReason ?? 'no reason given'})\n`,
      );
      await makeDir(dir);
      await appendFile(file, lines.join(''));
      await chmod(file, 0o644);
    });
  }

  /** Writes the old decision lines still open to `old-decisions.md` when there are some and the file is not there yet. */
  writeOldDecisions(backlogId: number, count: number): Promise<void> {
    if (count === 0) return Promise.resolve();
    return this.enqueue(backlogId, async () => {
      const dir = this.dir(backlogId);
      const file = join(dir, 'old-decisions.md');
      if (
        await access(file).then(
          () => true,
          () => false,
        )
      )
        return;
      const old = await this.backlogs.oldDecisions(backlogId);
      await makeDir(dir);
      await writeFileOf(
        file,
        old.map((line) => `- #${line.id}: ${line.text} (${line.who}, ${line.createdAt})\n`).join(''),
      );
    });
  }

  /**
   * Writes the person's messages of a milestone, whole, to `milestone-<number>-messages.md`: the ones the turn that
   * proposed it took and every one since it was made. A write that fails throws, so the turn fails and keeps its events.
   */
  writeMilestoneMessages(backlogId: number, number: number): Promise<void> {
    return this.run(backlogId, async () => {
      const messages = await this.chat.milestonePersonMessages(backlogId, number);
      const dir = this.dir(backlogId);
      await makeDir(dir);
      await writeFileOf(
        join(dir, `milestone-${number}-messages.md`),
        messages.length === 0
          ? `The person wrote no message for milestone ${number}.\n`
          : `${messages.map(storedMessageText).join('\n\n')}\n`,
      );
    });
  }

  private dir(backlogId: number): string {
    return join(agentStateDir(root(this.config), plannerChatKey(backlogId), sessionHome('backlog-plan')), 'briefs');
  }

  private removeTask(task: BacklogTaskRecord): Promise<void> {
    return rm(join(this.dir(task.backlogId), 'tasks', `${task.slug}.md`), { force: true });
  }

  /** Runs the write after the earlier writes of the backlog, and gives its failure to the caller; the next write still runs. */
  private run(backlogId: number, write: () => Promise<void>): Promise<void> {
    const done = (this.queues.get(backlogId) ?? Promise.resolve()).then(write);
    this.queues.set(
      backlogId,
      done.catch(() => undefined),
    );
    return done;
  }

  /** Runs the write as `run` does; a failed write is logged. */
  private enqueue(backlogId: number, write: () => Promise<void>): Promise<void> {
    return this.run(backlogId, write).catch((error: unknown) => {
      this.logger.error(`Could not write the brief files of backlog ${backlogId}: ${String(error)}`);
    });
  }
}
