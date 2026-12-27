import { Injectable, Logger } from '@nestjs/common';
import type { OnModuleDestroy } from '@nestjs/common';
import { AppConfig } from '../../../config/env/env';
import { runFolder } from '../../../core/files/run-folder';
import { backgroundWork } from '../../../core/runtime/background-work';
import { inOperation } from '../../../core/runtime/operation';
import { BacklogRepository } from '../../../history/backlog/backlog.repository';
import { backlogMessageKey } from '../../../history/backlog/message-key';
import type { BacklogRecord } from '../../../history/backlog/writers';
import { removeTreeAsync, root } from '../../../history/files/run-paths';
import { RunRepository } from '../../../history/runs/run.repository';
import { CommandService } from '../../commands/command.service';
import { RunFolders } from '../../lifecycle/run-folders';
import { PlaceKeeper } from '../../places/place-keeper';
import { plannerChatKey } from '../planner/chat-key';
import { BacklogActionSupport } from './action-support';

/** The planner's halt of a backlog, which the planner registers when it starts. */
type Halt = (backlogId: number) => Promise<void>;

/**
 * The owner's delete of a backlog. `mark` writes the mark and answers at once: the mark hides the backlog from every read,
 * and the planner halts. Each pass that sees the mark resumes its removal, which runs until it is done: it stops the runs
 * at work, removes the runs one after another (their merge requests stay open: nothing is written to the code host), removes the folders of
 * the planner's turns, its chat and its messages, and purges the rows and figures in one transaction. A failed step ends
 * the attempt, and the next pass goes on from what is left.
 */
@Injectable()
export class BacklogDeletes implements OnModuleDestroy {
  private readonly logger = new Logger(BacklogDeletes.name);
  private readonly work = backgroundWork.owner('BacklogDeletes');
  /** The backlogs whose removal runs now: a pass starts none of them again. */
  private readonly removing = new Set<number>();
  private halt: Halt | null = null;
  private closed = false;

  constructor(
    private readonly backlogs: BacklogRepository,
    private readonly support: BacklogActionSupport,
    private readonly runs: RunRepository,
    private readonly commands: CommandService,
    private readonly folders: RunFolders,
    private readonly keeper: PlaceKeeper,
    private readonly config: AppConfig,
  ) {}

  /** The planner registers its halt when it starts: the removal waits for it, so no turn of a deleted backlog runs. */
  onHalt(halt: Halt): void {
    this.halt = halt;
  }

  /** Stops the removals between their steps, and waits for the step under way. */
  async onModuleDestroy(): Promise<void> {
    this.closed = true;
    await this.work.settled();
  }

  /**
   * The owner's delete. The mark is written, the planner's halt starts without a wait, and the keeper is woken, so the
   * next pass releases the places of the backlog and resumes its removal.
   */
  async mark(actor: string | null, name: string): Promise<void> {
    const { who, backlog } = await this.support.owned(actor, name);
    await this.backlogs.markDeleting(backlog);
    this.logger.log(`${who} deletes backlog ${name}`);
    void this.work.track(this.haltAtMark(backlog.id as number));
    this.keeper.backlogWake();
  }

  /** Starts the removal of each marked backlog that has none under way. A restart finds the mark and goes on from it. */
  resume(backlogs: BacklogRecord[]): void {
    for (const backlog of backlogs) {
      const id = backlog.id as number;
      if (this.closed || this.removing.has(id)) continue;
      this.removing.add(id);
      void this.work.track(this.remove(backlog).finally(() => this.removing.delete(id)));
    }
  }

  /** One removal, from the planner's halt to the last row. A failed step ends this attempt, and the next pass tries again. */
  private async remove(backlog: BacklogRecord): Promise<void> {
    const id = backlog.id as number;
    try {
      await this.halt?.(id);
      const runs = await this.step(() => this.runs.backlogRuns(id));
      const top = runs.filter((run) => run.parentRunId === null);
      // A stop reaches a run that runs or waits, and an epic's stop reaches its parts; a run a stop does not reach stays as it is.
      for (const run of top.filter((run) => run.status === 'running' || run.status === 'waiting')) {
        await this.step(() => this.commands.submit('stop', run.key, {}));
      }
      // A run's parts go with it: the remove of an epic removes them. No merge request closes, so the host is not written.
      for (const run of top) {
        await this.step(() => this.commands.submit('remove', run.key, { keepRequests: true }));
      }
      const chatKey = plannerChatKey(id);
      const keys = [...(await this.step(() => this.backlogs.turnKeys(id))), chatKey, backlogMessageKey(id)];
      await this.step(async () => {
        for (const key of keys) await this.dropFolders(key);
      });
      await this.step(() => this.backlogs.purge(backlog, chatKey));
      this.logger.log(`backlog ${backlog.name} is deleted`);
    } catch (error) {
      this.logger.warn(
        `deleting backlog ${backlog.name} is tried again: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /** Removes what a key keeps on disk: its worktrees, agent state and /tmp, and its folder of data. */
  private async dropFolders(key: string): Promise<void> {
    await this.folders.remove(key);
    await removeTreeAsync(runFolder(root(this.config), key));
  }

  /**
   * Runs one step of the removal in an operation of its own. It is judged apart like a planner turn, so what it sends
   * counts neither against the pass that resumed the removal nor against the steps before and after it.
   */
  private step<T>(work: () => Promise<T>): Promise<T> {
    if (this.closed) return Promise.reject(new Error('the server stops'));
    return inOperation({ kind: 'planner turn', name: 'backlog delete' }, work);
  }

  /** The halt the mark starts: a failure is logged, and the removal's own halt fails its attempt instead. */
  private async haltAtMark(backlogId: number): Promise<void> {
    try {
      await this.halt?.(backlogId);
    } catch (error) {
      this.logger.warn(`halting the planner of backlog ${backlogId} failed: ${String(error)}`);
    }
  }
}
