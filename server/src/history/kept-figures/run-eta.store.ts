import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { etaAt } from '../../contract/views/eta';
import type { RunEta } from '../../contract/views/eta';
import type { StoredStateColumns } from '../run-state';
import { RunEntity } from '../runs/run.entity';
import { RunRepository } from '../runs/run.repository';
import { StepStatEntity } from '../stats/step-stat.entity';
import { FINISHED_ROW } from '../stats/finished';

import { waitsOfRuns } from '../waits/wait-stretches';

/** A timed estimate whose end moved by less than this is no change. */
const ETA_MOVE_MS = 60_000;

/** The run columns an estimate is worked out from. */
export type EtaRun = StoredStateColumns &
  Pick<RunEntity, 'id' | 'key' | 'status' | 'currentStep' | 'stepStartedAt' | 'parentRunId' | 'epicAt' | 'eta'>;

/** A subtask run of an epic, with the columns its task's status and estimate are worked out from. */
export type EpicTaskRun = StoredStateColumns &
  Pick<RunEntity, 'id' | 'key' | 'status' | 'taskId' | 'eta' | 'mergeOutcome' | 'currentStep'>;

/** What the estimate of one run is worked out from. */
interface EtaFacts {
  run: EtaRun;
  waits: { from: string; to: string | null }[];
  /** When the run first entered its current step. */
  enteredAt: string | null;
}

/** The estimate a run's `eta` column stores, or undefined for none or for text that cannot be read, counted down to `now`. */
export function storedEta(column: string | null, now: number): RunEta | undefined {
  if (column === null) return undefined;
  try {
    const eta = JSON.parse(column) as RunEta;
    return etaAt(eta, now);
  } catch {
    return undefined;
  }
}

/** The text a run's `eta` column stores for an estimate; null for none. */
export function etaColumn(eta: RunEta | null): string | null {
  return eta === null ? null : JSON.stringify(eta);
}

/** The kind of an estimate: none, timed, or the reason it has no time. */
function etaKind(eta: RunEta | null): string {
  if (eta === null) return 'none';
  return eta.doneAt === null ? eta.why : 'timed';
}

/** Whether `eta` is the estimate the column stores, or one of the same kind whose end moved by less than a minute. Unreadable text is never the same. */
function sameAsStored(column: string | null, eta: RunEta | null): boolean {
  let stored: RunEta | null;
  try {
    stored = column === null ? null : (JSON.parse(column) as RunEta);
  } catch {
    return false;
  }
  if (etaKind(stored) !== etaKind(eta)) return false;
  if (stored === null || eta === null || stored.doneAt === null || eta.doneAt === null) return true;
  return Math.abs(Date.parse(eta.doneAt) - Date.parse(stored.doneAt)) < ETA_MOVE_MS;
}

/**
 * The one place a run's estimate is stored, on the run's own row (kept figures, rule 20): the keeper that works it out
 * reads the facts here, with an epic's subtask runs, and keeps the result here. The write is not a change of the run's
 * state; it tells the live side that the `eta` column changed, so the run list, the run page and the backlog page re-read
 * what shows it.
 */
@Injectable()
export class RunEtaStore {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly runs: RunRepository,
  ) {}

  /**
   * The run's columns, its waits and its first entry into its current step; null when the run is gone. A caller that
   * has the run's row, with its estimate as stored, gives it, and the run is not read again.
   */
  async factsOf(runId: number, heard?: EtaRun): Promise<EtaFacts | null> {
    const run =
      heard ??
      (await this.dataSource.getRepository(RunEntity).findOne({
        select: {
          id: true,
          key: true,
          status: true,
          state: true,
          stateReason: true,
          currentStep: true,
          stepStartedAt: true,
          parentRunId: true,
          epicAt: true,
          eta: true,
        },
        where: { id: runId },
      }));
    if (!run) return null;
    const waits = (await waitsOfRuns(this.dataSource.manager, [run.id])).get(run.id) ?? [];
    return {
      run,
      waits: waits.map((wait) => ({ from: wait.startedAt, to: wait.endedAt })),
      enteredAt: await this.firstEntry(run),
    };
  }

  /**
   * Stores the estimate, or null for a run that has none, and tells the live side, only when its kind differs from the
   * stored one or its end moved by a minute or more. Resolves true when it wrote the estimate, false when it kept the stored one.
   */
  async keep(run: Pick<EtaRun, 'id' | 'key' | 'eta'>, eta: RunEta | null): Promise<boolean> {
    if (sameAsStored(run.eta, eta)) return false;
    await this.dataSource.getRepository(RunEntity).update({ id: run.id }, { eta: etaColumn(eta) });
    this.runs.notify(run.key, ['eta']);
    return true;
  }

  /** The subtask runs of an epic, with what their tasks' status and estimates are worked out from. */
  async tasksOf(epicId: number): Promise<EpicTaskRun[]> {
    return this.dataSource.getRepository(RunEntity).find({
      select: {
        id: true,
        key: true,
        status: true,
        taskId: true,
        eta: true,
        state: true,
        stateReason: true,
        mergeOutcome: true,
        currentStep: true,
      },
      where: { parentRunId: epicId },
    });
  }

  /** The earliest entry into the current step among the run's recorded visits, else the start of its current visit. */
  private async firstEntry(run: EtaRun): Promise<string | null> {
    const visits = await this.dataSource.getRepository(StepStatEntity).find({
      select: { stepStartedAt: true, startedAt: true },
      where: { runId: run.id, step: run.currentStep, ...FINISHED_ROW },
    });
    const entries = visits.map((visit) => visit.stepStartedAt ?? visit.startedAt).sort();
    return entries[0] ?? run.stepStartedAt;
  }
}
