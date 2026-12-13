import { join } from 'path';
import { Injectable, Logger } from '@nestjs/common';
import { In, IsNull } from 'typeorm';
import { AppConfig } from '../../config/env/env';
import { Clock } from '../../core/clock';
import { isKeptKind, listRunEntries, runFileKeys, runFileOwner } from '../../core/files/run-files';
import { CommandRepository } from '../../history/commands/command.repository';
import type { RunEntity } from '../../history/entities';
import { removeTreeAsync, root } from '../../history/files/run-paths';
import { RunRepository } from '../../history/runs/run.repository';
import { RunFolders } from '../lifecycle/run-folders';
import { runFinish } from '../lifecycle/run-finished';

const DAY_MS = 86_400_000;

/** The states a run can be finished in: done, a wait on its merge or on a person, and a stopped or failed subtask of a finished epic. */
const FINISHABLE_STATES = ['done', 'waiting', 'stopped', 'failed'];

/** What one pass does for a run: whether its files go, and the entries of `data/` that are its files. */
interface Pass {
  run: RunEntity;
  at: number;
  aged: boolean;
  entries: string[];
}

/**
 * Takes the worktrees, agent state and /tmp folders of a finished run, and its output files, check outputs and logs
 * once it finished long ago. A run is finished by the one rule of `runFinish`; a merged, closed or skipped run is freed
 * at once, the rest after its age. A run that is not finished keeps everything. The rows, documents, events, branches,
 * refs, sessions and the stored chat ids stay, so a run can always be picked up again. The one row that goes is a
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
  ) {}

  /**
   * Frees every merged, closed or skipped run at once, frees every other finished run that finished more than `days`
   * ago, and removes the files of finished runs that finished more than `days` ago. 0 keeps the done runs and all files.
   * Removes the ended commands of no run that ended more than `days` ago, then the /tmp folder of a run that no longer
   * exists. Lists the runs where something was removed. It reads the runs that own files and the finished runs whose
   * workspace is still there, so it is the daily pass; `freeSettled` is the one of every few minutes.
   */
  async apply(days: number, except?: string): Promise<string[]> {
    const cleaned: string[] = [];
    for (const pass of await this.passes(days, except)) {
      if (await this.clean(pass.run, pass.aged, pass.entries)) {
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
    for (const run of await this.runs.listRuns({ state: 'done', workspace: IsNull() })) {
      if (!this.runs.held(run) && runFinish(run, new Map())?.settled && (await this.clean(run, false, []))) {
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

  /**
   * Removes the Git metadata that containers left in the agent state of a run that is finished or gone. The entries are
   * listed before the runs are read, so an entry made meanwhile is never taken; a held run's, a working run's and an
   * ended run's that a person may resume stay. A failure is logged per entry and the next one goes on.
   */
  async removeLeftGitMetadata(): Promise<void> {
    const left = await this.folders.leftGitMetadata();
    const byId = new Map<number, RunEntity>();
    for (const run of await this.runs.listByKeys([...left.keys()])) {
      byId.set(run.id, run);
    }
    await this.withParents(byId);
    const runs = new Map([...byId.values()].map((run) => [run.key, run]));
    for (const [key, paths] of left) {
      const run = runs.get(key);
      if (run && (this.runs.held(run) || runFinish(run, byId) === null)) {
        continue;
      }
      for (const path of paths) {
        try {
          await removeTreeAsync(path);
        } catch (error) {
          this.logger.warn(`removing ${path} failed: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    }
  }

  /** Cleans the oldest finished run that is at least a day old. Null when there is none. A run with only files left frees no disk. */
  async cleanOldest(except: string): Promise<string | null> {
    for (const pass of await this.passes(1, except)) {
      if (pass.run.workspace !== 'removed' && (await this.clean(pass.run, pass.aged, pass.entries))) {
        return pass.run.key;
      }
    }
    return null;
  }

  /** Frees the folders of one run now, through the one removal. A held run is left alone: false. */
  async free(run: RunEntity): Promise<boolean> {
    return !this.runs.held(run) && (await this.clean(run, false, []));
  }

  /**
   * The one gate, never a held run or `except`: a finished run whose workspace is not removed and which is settled
   * or old enough, and a finished run old enough whose files are still there. The files are listed before the runs
   * are read, because a run's row exists before any file of it.
   */
  private async passes(days: number, except?: string): Promise<Pass[]> {
    const entries = days > 0 ? await listRunEntries(root(this.config)) : [];
    const byId = await this.readable(runFileKeys(entries));
    const runs = [...byId.values()].sort(newestFirst);
    const files = ownedFiles(entries, new Set(runs.map((run) => run.key)));
    const limit = this.clock.now() - days * DAY_MS;
    const passes: Pass[] = [];
    for (const run of runs) {
      const finish = run.key === except || this.runs.held(run) ? null : runFinish(run, byId);
      const aged = finish !== null && days > 0 && finish.at <= limit;
      if (finish && (aged || (finish.settled && run.workspace !== 'removed'))) {
        passes.push({ run, at: finish.at, aged, entries: files.get(run.key) ?? [] });
      }
    }
    return passes.sort((a, b) => a.at - b.at);
  }

  /**
   * The runs a pass can act on, by id: the runs the file names may belong to, the finished runs whose workspace is still
   * there, and every parent of those, since the finish of a subtask is its epic's. A freed run with no file left is not read.
   */
  private async readable(keys: readonly string[]): Promise<Map<number, RunEntity>> {
    const byId = new Map<number, RunEntity>();
    const add = (rows: RunEntity[]) => rows.forEach((row) => byId.set(row.id, row));
    add(await this.runs.listByKeys(keys));
    add(await this.runs.listRuns({ workspace: IsNull(), state: In(FINISHABLE_STATES) }));
    return this.withParents(byId);
  }

  /** The runs with every parent of them, since the finish of a subtask is its epic's. */
  private async withParents(byId: Map<number, RunEntity>): Promise<Map<number, RunEntity>> {
    const asked = new Set<number>();
    for (let ids = unreadParents(byId, asked); ids.length > 0; ids = unreadParents(byId, asked)) {
      ids.forEach((id) => asked.add(id));
      (await this.runs.listRuns({ id: In(ids) })).forEach((row) => byId.set(row.id, row));
    }
    return byId;
  }

  /**
   * A failure is logged and the run stays as it was marked, so one run does not stop the others. The folders go
   * when they are still there; the files go with them when `aged`.
   */
  private async clean(run: RunEntity, aged: boolean, entries: readonly string[]): Promise<boolean> {
    try {
      const freed = run.workspace === 'removed';
      if (!freed) {
        await this.folders.remove(run.key);
      }
      for (const entry of aged ? entries : []) {
        await removeTreeAsync(join(root(this.config), 'data', entry));
      }
      if (!freed) {
        await this.runs.markWorkspaceRemoved(run.key);
      }
      return !freed || (aged && entries.length > 0);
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

/** The output files, check outputs and log folders of each run, by the one matcher. Sessions and launches stay. */
function ownedFiles(entries: readonly string[], keys: ReadonlySet<string>): Map<string, string[]> {
  const files = new Map<string, string[]>();
  for (const entry of entries) {
    const owner = runFileOwner(entry, keys);
    if (owner && !isKeptKind(owner.kind)) {
      files.set(owner.key, [...(files.get(owner.key) ?? []), entry]);
    }
  }
  return files;
}
