import { Injectable } from '@nestjs/common';
import type { SandboxMount } from '../../../core/files/sandbox-mount';
import { currentOperations } from '../../../core/runtime/operation';
import { BacklogRepository } from '../../../history/backlog/backlog.repository';
import { mountsForStep, worktreePath } from '../../../git/repo-names';

/** The open operation that is innermost, or none when no operation is open. */
function innermostOpen(): object | null {
  return [...currentOperations()].reverse().find((operation) => !operation.ended) ?? null;
}

/** The mounts a step may write: every mount but the read-only copies. */
export function writtenMounts(mounts: SandboxMount[]): SandboxMount[] {
  return mounts.filter((mount) => !mount.scratch);
}

/** The one reader of a run's repository access: a read-only repository is a scratch copy, never published. */
@Injectable()
export class RepositoryAccess {
  /** The answer per run, held for the innermost operation that is open, so one operation reads it once. */
  private readonly answers = new WeakMap<object, Map<number, Promise<string[]>>>();

  constructor(private readonly backlogs: BacklogRepository) {}

  /** The names of the read-only repositories of the run's backlog; a part reads its epic's. */
  readOnly(run: { id: number; parentRunId: number | null }): Promise<string[]> {
    const operation = innermostOpen();
    if (operation === null) return this.backlogs.readOnlyOfRun(run);
    const perRun = this.answersOf(operation);
    const held = perRun.get(run.id);
    if (held !== undefined) return held;
    const answer = this.backlogs.readOnlyOfRun(run);
    perRun.set(run.id, answer);
    // A failed read is not held: the next read of the operation asks again.
    answer.catch(() => perRun.delete(run.id));
    return answer;
  }

  private answersOf(operation: object): Map<number, Promise<string[]>> {
    const perRun = this.answers.get(operation) ?? new Map<number, Promise<string[]>>();
    this.answers.set(operation, perRun);
    return perRun;
  }

  /** The read-only repository names of each run, by run id, in one read: a watch pass reads access for all its runs together. */
  readOnlyOfRuns(runs: { id: number; parentRunId: number | null }[]): Promise<Map<number, string[]>> {
    return this.backlogs.readOnlyOfRuns(runs);
  }

  /** The given names that are read only; a marked name the run does not have is left out, as the names given are the run's own. */
  async readOnlyAmong(run: { id: number; parentRunId: number | null }, names: string[]): Promise<string[]> {
    const readOnly = await this.readOnly(run);
    return names.filter((name) => readOnly.includes(name));
  }

  /** The names that are written, not read only. */
  async written(run: { id: number; parentRunId: number | null }, names: string[]): Promise<string[]> {
    const readOnly = await this.readOnly(run);
    return names.filter((name) => !readOnly.includes(name));
  }

  /** The step's repository mounts, the read-only ones marked as scratch copies; a target path is not a repository. */
  async mounts(
    run: { id: number; parentRunId: number | null },
    root: string,
    key: string,
    names: string[],
    targetPath: string | null,
  ): Promise<SandboxMount[]> {
    const mounts = mountsForStep(root, key, names, targetPath);
    if (targetPath) return mounts;
    const readOnly = await this.readOnly(run);
    const scratch = new Set(
      names.filter((name) => readOnly.includes(name)).map((name) => worktreePath(root, key, name)),
    );
    return mounts.map((mount) => (scratch.has(mount.hostPath) ? { ...mount, scratch: true } : mount));
  }
}
