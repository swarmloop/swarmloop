import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { etaAt } from '../../contract/views/eta';
import type { RunEta } from '../../contract/views/eta';
import type { StoredStateColumns } from '../run-state';
import { RunEntity } from '../runs/run.entity';
import { RunRepository } from '../runs/run.repository';
import { StepStatEntity } from '../stats/step-stat.entity';
import { waitsOfRuns } from '../waits/wait-stretches';

/** The run columns an estimate is worked out from. */
type EtaRun = StoredStateColumns &
  Pick<RunEntity, 'id' | 'key' | 'status' | 'currentStep' | 'stepStartedAt' | 'parentRunId' | 'epicAt' | 'eta'>;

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

/**
 * The one place a run's estimate is stored, on the run's own row (kept figures, rule 20): the keeper that works it out
 * reads the facts here and keeps the result here. The write is not a change of the run's state; it tells the live side
 * that the `eta` column changed, so the run list, the run page and the backlog page re-read what shows it.
 */
@Injectable()
export class RunEtaStore {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly runs: RunRepository,
  ) {}

  /** The run's columns, its waits and its first entry into its current step; null when the run is gone. */
  async factsOf(runId: number): Promise<EtaFacts | null> {
    const run = await this.dataSource.getRepository(RunEntity).findOne({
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
    });
    if (!run) return null;
    const waits = (await waitsOfRuns(this.dataSource.manager, [run.id])).get(run.id) ?? [];
    return {
      run,
      waits: waits.map((wait) => ({ from: wait.startedAt, to: wait.endedAt })),
      enteredAt: await this.firstEntry(run),
    };
  }

  /** Stores the estimate, or null for a run that has none, when it differs from the one stored, and tells the live side. */
  async keep(run: Pick<EtaRun, 'id' | 'key' | 'eta'>, eta: RunEta | null): Promise<void> {
    const text = eta === null ? null : JSON.stringify(eta);
    if (text === run.eta) return;
    await this.dataSource.getRepository(RunEntity).update({ id: run.id }, { eta: text });
    this.runs.notify(run.key, ['eta']);
  }

  /** The earliest entry into the current step among the run's recorded visits, else the start of its current visit. */
  private async firstEntry(run: EtaRun): Promise<string | null> {
    const visits = await this.dataSource.getRepository(StepStatEntity).find({
      select: { stepStartedAt: true, startedAt: true },
      where: { runId: run.id, step: run.currentStep },
    });
    const entries = visits.map((visit) => visit.stepStartedAt ?? visit.startedAt).sort();
    return entries[0] ?? run.stepStartedAt;
  }
}
