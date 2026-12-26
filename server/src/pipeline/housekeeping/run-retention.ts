import { Injectable, Logger } from '@nestjs/common';
import { In, IsNull, type FindOptionsSelect } from 'typeorm';
import { AppConfig } from '../../config/env/env';
import { Clock } from '../../core/clock';
import { runFolder } from '../../core/files/run-folder';
import { CommandRepository } from '../../history/commands/command.repository';
import type { RunEntity } from '../../history/entities';
import { removeTreeAsync, root } from '../../history/files/run-paths';
import { RunRemoval } from '../../history/runs/run-removal';
import { RunRepository } from '../../history/runs/run.repository';
import { RunFolders } from '../lifecycle/run-folders';
import { runFinish } from '../lifecycle/run-finished';

const DAY_MS = 86_400_000;

/** The states a run can be finished in: done, a wait on its merge or on a person, and a stopped or failed subtask of a finished epic. */
const FINISHABLE_STATES = ['done', 'waiting', 'stopped', 'failed'];

/** The columns the retention reads of a run: what `held`, `runFinish` and the cleaning use, and the two that tell what is freed. */
const RETENTION_COLUMNS: FindOptionsSelect<RunEntity> = {
  id: true,
  key: true,
  createdAt: true,
  updatedAt: true,
  doneAt: true,
  status: true,
  state: true,
  stateReason: true,
  mergeOutcome: true,
  parentRunId: true,
  ownerPid: true,
  ownerInstance: true,
  activeAttempt: true,
  workspace: true,
  filesRemovedAt: true,
};

/** What one pass does for a run: whether its run folder and heavy rows go. */
interface Pass {
  run: RunEntity;
  at: number;
  aged: boolean;
}

/**
 * Takes the worktrees, agent state and /tmp folders of a finished run, and its run folder and heavy rows
 * once it finished long ago. A run is finished by the one rule of `runFinish`; a merged, closed or skipped run is freed
 * at once, the rest after its age. A run that is not finished keeps everything. The run row, its step summaries,
 * documents, branches, refs, sessions and the stored chat ids stay, so a run can always be picked up again; the heavy
 * detail rows (step events, call texts, samples) go with its folder. The one other row that goes is a
 * command of no run (creating a repository, refreshing the remote list) that ended long ago.
 */
@Injectable()
export class RunRetention {
  private readonly logger = new Logger(RunRetention.name);

  constructor(
    private readonly runs: RunRepository,
    private readonly folders: RunFolders,
    private readonly config: AppConfig,
    private readonly clock: Clock,
    private readonly commands: CommandRepository,
    private readonly removal: RunRemoval,
  ) {}

  /**
   * Frees every merged, closed or skipped run at once, frees every other finished run that finished more than `days`
   * ago, and removes the run folder and heavy rows of finished runs that finished more than `days` ago. 0 keeps the
   * done runs and all files. Removes the ended commands of no run that ended more than `days` ago, then the /tmp folder
   * of a run that no longer exists. Lists the runs where something was removed. It reads the finished runs whose
   * workspace is still there or whose files are not removed, so it is the daily pass; `freeSettled` is the one of every
   * few minutes.
   */
  async apply(days: number, except?: string): Promise<string[]> {
    const cleaned: string[] = [];
    for (const pass of await this.passes(days, except)) {
      if (await this.clean(pass.run, pass.aged)) {
        cleaned.push(pass.run.key);
      }
    }
    await this.removeEndedCommands(days);
    await this.folders.removeLeftTmp();
    return cleaned;
  }

  /** Frees the workspace of every merged, closed or skipped run that still has one, by a read of those runs only. Lists the runs it freed. */
  async freeSettled(): Promise<string[]> {
    const freed: string[] = [];
    for (const run of await this.runs.listRuns({ state: 'done', workspace: IsNull() }, RETENTION_COLUMNS)) {
      if (!this.runs.held(run) && runFinish(run, new Map())?.settled && (await this.clean(run, false))) {
        freed.push(run.key);
      }
    }
    return freed;
  }

  /** Removes the ended commands of no run that ended more than `days` ago; none when `days` is 0. A failure is logged, so the sweep that follows still runs. */
  async removeEndedCommands(days: number): Promise<void> {
    if (days <= 0) {
      return;
    }
    try {
      await this.commands.removeEndedOfNoRun(new Date(this.clock.now() - days * DAY_MS).toISOString());
    } catch (error) {
      this.logger.warn(
        `ended commands of no run were not removed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /** Cleans the oldest finished run that is at least a day old. Null when there is none. A run with only files left frees no disk. */
  async cleanOldest(except: string): Promise<string | null> {
    for (const pass of await this.passes(1, except)) {
      if (pass.run.workspace !== 'removed' && (await this.clean(pass.run, pass.aged))) {
        return pass.run.key;
      }
    }
    return null;
  }

  /** Frees the folders of one run now, through the one removal. A held run is left alone: false. */
  async free(run: RunEntity): Promise<boolean> {
    return !this.runs.held(run) && (await this.clean(run, false));
  }

  /**
   * The one gate, never a held run or `except`: a finished run whose workspace is not removed and which is settled
   * or old enough, and a finished run old enough whose files are not removed yet. The runs come from the database.
   */
  private async passes(days: number, except?: string): Promise<Pass[]> {
    const byId = await this.readable(days > 0);
    const limit = this.clock.now() - days * DAY_MS;
    const passes: Pass[] = [];
    for (const run of [...byId.values()].sort(newestFirst)) {
      const finish = run.key === except || this.runs.held(run) ? null : runFinish(run, byId);
      const aged = finish !== null && days > 0 && finish.at <= limit && run.filesRemovedAt === null;
      if (finish && (aged || (finish.settled && run.workspace !== 'removed'))) {
        passes.push({ run, at: finish.at, aged });
      }
    }
    return passes.sort((a, b) => a.at - b.at);
  }

  /**
   * The runs a pass can act on, by id: the finished runs whose workspace is still there, and with `aging` those whose
   * files are not removed yet, and every parent of those, since the finish of a subtask is its epic's. Without aging
   * (never) a run whose workspace is freed is not read.
   */
  private async readable(aging: boolean): Promise<Map<number, RunEntity>> {
    const state = In(FINISHABLE_STATES);
    const rows = await this.runs.listRuns(
      aging
        ? [
            { state, workspace: IsNull() },
            { state, filesRemovedAt: IsNull() },
          ]
        : { state, workspace: IsNull() },
      RETENTION_COLUMNS,
    );
    return this.withParents(new Map(rows.map((row) => [row.id, row])));
  }

  /** The runs with every parent of them, since the finish of a subtask is its epic's. */
  private async withParents(byId: Map<number, RunEntity>): Promise<Map<number, RunEntity>> {
    const asked = new Set<number>();
    for (let ids = unreadParents(byId, asked); ids.length > 0; ids = unreadParents(byId, asked)) {
      ids.forEach((id) => asked.add(id));
      (await this.runs.listRuns({ id: In(ids) }, RETENTION_COLUMNS)).forEach((row) => byId.set(row.id, row));
    }
    return byId;
  }

  /**
   * A failure is logged and the run stays as it was marked, so one run does not stop the others. The folders go
   * when they are still there; the run folder and the heavy rows go with them when `aged`.
   */
  private async clean(run: RunEntity, aged: boolean): Promise<boolean> {
    try {
      const freed = run.workspace === 'removed';
      if (!freed) {
        await this.folders.remove(run.key);
      }
      if (aged) {
        await removeTreeAsync(runFolder(root(this.config), run.key));
        await this.removal.removeDetails(run);
      }
      if (!freed) {
        await this.runs.markWorkspaceRemoved(run.key);
      }
      return !freed || aged;
    } catch (error) {
      this.logger.warn(`retention of ${run.key} failed: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
  }
}

/** The ids of the parents of these runs that are not read yet and were not asked for. */
function unreadParents(byId: ReadonlyMap<number, RunEntity>, asked: ReadonlySet<number>): number[] {
  const ids = new Set<number>();
  for (const { parentRunId } of byId.values()) {
    if (parentRunId !== null && !byId.has(parentRunId) && !asked.has(parentRunId)) {
      ids.add(parentRunId);
    }
  }
  return [...ids];
}

/** The order of `RunRepository.listRuns`. */
function newestFirst(a: RunEntity, b: RunEntity): number {
  return b.createdAt.localeCompare(a.createdAt) || b.id - a.id;
}
