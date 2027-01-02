import type { DataSource, Repository } from 'typeorm';
import type { Clock } from '../../core/clock';
import { SERVER_INSTANCE } from '../../core/runtime/server-instance';
import { inStatusChange, leftColumns, stateColumns, type RunStateChange } from '../run-state';
import { touchBacklog } from '../backlog/rows/change-times';
import { transaction } from '../database/transaction';
import { RunEntity } from '../entities';
import { addOutcomeChange, lockOutcome } from '../kept-figures/run-outcome';
import { adoptRow, changedColumns, runOf } from './run-read';
import type { RunOpenItems } from './run-open-items';
import { followRun } from '../step-status';

/** What a release changes: the state, and the step start time and the merge's requirements when it sets them. */
export type ReleaseChange = RunStateChange & {
  stepStartedAt?: string | null;
  requirements?: { met: number; total: number };
};

/** What a release needs: the database, the run rows, time, the open items of a run and the dashboard notice. */
interface ReleaseDeps {
  dataSource: DataSource;
  runs: Repository<RunEntity>;
  clock: Clock;
  openItems: RunOpenItems;
  notify: (key: string, columns: readonly string[], row: RunEntity) => void;
  tell: (key: string, steps: readonly string[]) => void;
}

/**
 * Gives the run back after a hold that stored no visit, if it is still the holder's.
 * Another writer that took the run in between keeps it. Either way the row in the database is returned.
 * The outcome figures of the write are added in the same transaction, and so is the status of the current step.
 */
export async function releaseRun(deps: ReleaseDeps, run: RunEntity, change: ReleaseChange): Promise<RunEntity> {
  await writeRelease(deps, run, change, false);
  return run;
}

/**
 * The same write as `releaseRun`, made only while the run has no merge outcome: that is a condition of the update
 * itself, so of two writers the later one finds a row that does not match. It then writes nothing, adds no figures and
 * tells nobody, and the run is given back as stored. True when this call wrote.
 */
export function releaseUnmergedRun(deps: ReleaseDeps, run: RunEntity, change: ReleaseChange): Promise<boolean> {
  return writeRelease(deps, run, change, true);
}

async function writeRelease(
  deps: ReleaseDeps,
  run: RunEntity,
  change: ReleaseChange,
  unmergedOnly: boolean,
): Promise<boolean> {
  const { stepStartedAt, requirements, ...state } = change;
  const attempt = run.activeAttempt;
  const partWait = !!state.facts?.epicPlanner;
  Object.assign(
    run,
    stateColumns(run, { ...state, activeAttempt: null, at: deps.clock.iso() }),
    stepStartedAt === undefined ? {} : { stepStartedAt },
  );
  const at = deps.clock.iso();
  const columns = {
    ...changedColumns(run),
    ...(requirements ? { requirementsMet: requirements.met, requirementsTotal: requirements.total } : {}),
    updatedAt: at,
    revision: () => 'revision + 1',
  };
  let steps: string[] = [];
  const stored = await inStatusChange(run.key, () =>
    transaction(deps.dataSource, async (manager) => {
      const before = await lockOutcome(manager, run.id);
      const released = await manager
        .getRepository(RunEntity)
        .createQueryBuilder()
        .update()
        .set(columns)
        .where(
          `id = :id AND active_attempt IS NOT DISTINCT FROM :attempt${unmergedOnly ? ' AND merge_outcome IS NULL' : ''}`,
          {
            id: run.id,
            attempt,
          },
        )
        .returning('*')
        .execute();
      const row = released.affected ? runOf(manager, (released.raw as Record<string, unknown>[])[0]) : undefined;
      if (!row && unmergedOnly) return null;
      if (row) {
        await touchBacklog(manager, run.backlogId, at);
        if (before) await addOutcomeChange(manager, run.id, before, row);
      }
      // A part's wait comes from the questions its epic keeps, so the part's own documents do not recompute it.
      const held = (partWait ? null : await deps.openItems.hold(manager, { id: run.id }, row)) ?? row;
      if (held) steps = await followRun(manager, before, held);
      return held;
    }),
  );
  adoptRow(run, stored ?? (await deps.runs.findOneByOrFail({ id: run.id })));
  if (unmergedOnly && !stored) return false;
  deps.notify(run.key, Object.keys(columns), run);
  deps.tell(run.key, steps);
  return true;
}

/**
 * Stores the requirements of a merged run that has none and adds them to the figures it counted, in one transaction.
 * False when the run has requirements already or is gone.
 */
export async function keepRequirementsOf(
  dataSource: DataSource,
  runId: number,
  fact: { met: number; total: number },
): Promise<boolean> {
  return transaction(dataSource, async (manager) => {
    const updated = await manager
      .getRepository(RunEntity)
      .createQueryBuilder()
      .update()
      .set({ requirementsMet: fact.met, requirementsTotal: fact.total })
      .where('id = :id AND requirements_total IS NULL', { id: runId })
      .execute();
    if (!updated.affected) return false;
    await addOutcomeChange(manager, runId, { requirementsMet: null, requirementsTotal: null });
    return true;
  });
}

/**
 * Marks the runs this server owns as left, in one statement by `IDX_runs_running_owner`: no revision, no update time,
 * so a write of another column never overwrites the mark and no claim in flight loses to it. Returns how many.
 */
export async function leaveRuns(dataSource: DataSource, at: string): Promise<number> {
  const result = await dataSource
    .getRepository(RunEntity)
    .createQueryBuilder()
    .update()
    .set(leftColumns(at))
    .where("status = 'running' AND owner_instance = :instance", { instance: SERVER_INSTANCE })
    .execute();
  return result.affected ?? 0;
}
