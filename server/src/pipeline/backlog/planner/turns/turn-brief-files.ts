import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { appendFile, chmod, mkdir, readFile, rm, writeFile } from 'fs/promises';
import { join } from 'path';
import { AppConfig } from '../../../../config/env/env';
import { sessionHome } from '../../../../history/accounts/session-group';
import { BacklogRepository, type BacklogTaskRecord } from '../../../../history/backlog/backlog.repository';
import type { TaskWriteListener } from '../../../../history/backlog/task-writes';
import type { DecisionRecord } from '../../../../history/backlog/writers';
import { root } from '../../../../history/files/run-paths';
import { agentStateDir } from '../../../../sandbox/launch/launch';
import { plannerChatKey } from '../chat-key';
import { hasBriefFile, NONE } from './turn-lines';

async function makeDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true });
  await chmod(dir, 0o755);
}

async function writeFileOf(file: string, text: string): Promise<void> {
  await writeFile(file, text);
  await chmod(file, 0o644);
}

/**
 * Keeps the files the planner chat reads from `/work/brief`: the brief of each task that has not started, and every
 * decision in the order recorded. It hears each task and decision write of `BacklogRepository` once it has committed and
 * writes only what that write changed. The writes of one backlog go one after another.
 */
@Injectable()
export class TurnBriefFiles implements TaskWriteListener, OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(TurnBriefFiles.name);
  private readonly queues = new Map<number, Promise<void>>();

  constructor(
    private readonly backlogs: BacklogRepository,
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

  decisionAdded(record: DecisionRecord): Promise<void> {
    return this.enqueue(record.backlogId, async () => {
      const dir = this.dir(record.backlogId);
      const file = join(dir, 'decisions.md');
      const line = `- ${record.text} (${record.who}, ${record.createdAt})\n`;
      await makeDir(dir);
      const held = await readFile(file, 'utf8').catch(() => NONE);
      if (held.trim() === NONE) await writeFileOf(file, line);
      else await appendFile(file, line);
    });
  }

  private dir(backlogId: number): string {
    return join(agentStateDir(root(this.config), plannerChatKey(backlogId), sessionHome('backlog-plan')), 'briefs');
  }

  private removeTask(task: BacklogTaskRecord): Promise<void> {
    return rm(join(this.dir(task.backlogId), 'tasks', `${task.slug}.md`), { force: true });
  }

  /** Runs the write after the earlier writes of the backlog; a failed write is logged and the next one still runs. */
  private enqueue(backlogId: number, write: () => Promise<void>): Promise<void> {
    const next = (this.queues.get(backlogId) ?? Promise.resolve()).then(write).catch((error: unknown) => {
      this.logger.error(`Could not write the brief files of backlog ${backlogId}: ${String(error)}`);
    });
    this.queues.set(backlogId, next);
    return next;
  }
}
