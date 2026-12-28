import { IsNull, type Repository } from 'typeorm';
import type { LastPassFailure } from '../../contract/views/run-summary';
import type { LiveHub } from '../../live/live.hub';
import type { StartWaitColumns } from '../run-state';
import { titleColumns, unseenStartWait } from '../run-state';
import { SET_PASS_FAILURE } from '../waits/pass-failure';
import { RunEntity } from '../entities';

/** A quiet write of a run copy through the one door for a change to a run's row. */
type QuietWrite = (key: string, apply: (run: RunEntity) => void) => Promise<unknown>;

/**
 * The writes of one column or two of a run row, each a single statement that skips the revision. Each says which
 * columns it wrote to the live side, or nothing when it is quiet.
 */
export class RunRecords {
  constructor(
    private readonly runs: Repository<RunEntity>,
    private readonly quietWrite: QuietWrite,
    private readonly live?: LiveHub,
  ) {}

  /** Stores the fingerprint without a run change: no revision, no update time, no notice. */
  async recordSubtaskFingerprint(parent: RunEntity, subtaskFingerprint: string): Promise<void> {
    await this.runs.update({ id: parent.id }, { subtaskFingerprint });
  }

  /**
   * Stores the final figures of a done run that has none and whose done time is still `doneAt`, without a run change:
   * no revision, no update time, no notice. False when the run is not in that state any more.
   */
  async storeFinalFigures(id: number, doneAt: string | null, finalFigures: string): Promise<boolean> {
    const result = await this.runs.update(
      { id, status: 'done', doneAt: doneAt ?? IsNull(), finalFigures: IsNull() },
      { finalFigures },
    );
    return (result.affected ?? 0) > 0;
  }

  /** Merges the base tips of some repositories into the run's own, without a run change. A key with no run changes nothing. */
  async recordBaseTips(key: string, tips: Record<string, string>): Promise<void> {
    await this.quietWrite(key, (run) => {
      run.baseTips = { ...run.baseTips, ...tips };
    });
  }

  /**
   * Sets or clears the failure of the run's last pass in a single statement, without a state change: no revision, no
   * update time. A failure already set keeps its since. Clearing an empty column changes nothing and sends no notice.
   */
  async recordPassFailure(key: string, failure: LastPassFailure | null): Promise<void> {
    const update = this.runs.createQueryBuilder().update(RunEntity).where('key = :key', { key });
    const result =
      failure === null
        ? await update.set({ lastPassFailure: null }).andWhere('last_pass_failure IS NOT NULL').execute()
        : await update.set({ lastPassFailure: () => SET_PASS_FAILURE }).setParameters(failure).execute();
    if ((result.affected ?? 0) > 0) this.wrote(key, ['lastPassFailure']);
  }

  /** Stores the title in a single statement and tells the dashboard. */
  async recordTitle(run: RunEntity, title: string): Promise<void> {
    const columns = titleColumns(title);
    await this.runs.update({ id: run.id }, columns);
    this.wrote(run.key, Object.keys(columns));
  }

  /**
   * Stores what an agent start of a running run waits for. It writes only while the row still reads `running` and
   * only when the columns differ, and leaves the revision: the wait is no change of the run. Tells the dashboard when written.
   */
  async recordStartWait(
    seen: Pick<RunEntity, 'id' | 'key'> & StartWaitColumns,
    columns: StartWaitColumns,
  ): Promise<boolean> {
    const unseen = unseenStartWait(seen, columns);
    if (Object.keys(unseen).length === 0) return false;
    const written = await this.runs.update({ id: seen.id, status: 'running' }, unseen);
    if (!written.affected) return false;
    this.wrote(seen.key, Object.keys(unseen));
    return true;
  }

  /**
   * Raises the generation by one in a single statement. With a `commandId` it raises the generation only when the run's
   * replay command is another one, and stores that id in the same statement, so a Replay that runs again after a restart
   * counts once. Without one it raises the generation every time.
   */
  async bumpGeneration(key: string, commandId?: string): Promise<void> {
    if (commandId === undefined) {
      await this.runs.increment({ key }, 'generation', 1);
      this.wrote(key, ['generation']);
      return;
    }
    const result = await this.runs
      .createQueryBuilder()
      .update(RunEntity)
      .set({ generation: () => 'generation + 1', replayCommand: commandId })
      .where('key = :key AND replay_command IS DISTINCT FROM :commandId', { key, commandId })
      .execute();
    if (result.affected) this.wrote(key, ['generation', 'replayCommand']);
  }

  /** Marks the worktrees of a run as removed by retention, in a single statement. */
  async markWorkspaceRemoved(key: string): Promise<void> {
    await this.runs.update({ key }, { workspace: 'removed' });
    this.wrote(key, ['workspace']);
  }

  /** A run that comes back to work has files again, so its next retention clean is due: `files_removed_at` is cleared with the workspace flag. */
  async clearWorkspaceRemoved(key: string): Promise<void> {
    await this.runs.update({ key }, { workspace: null, filesRemovedAt: null });
    this.wrote(key, ['workspace', 'filesRemovedAt']);
  }

  private wrote(key: string, columns: readonly string[]): void {
    this.live?.changed({ kind: 'run', key, columns });
  }
}
