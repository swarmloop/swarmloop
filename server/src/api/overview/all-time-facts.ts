import { Injectable } from '@nestjs/common';
import { FigureReads, type TotalsRow } from '../../history/kept-figures/figure-reads';
import type { RangeUnits } from '../../history/kept-figures/units/unit-reads';
import type { AllTimeFacts } from './period/facts';

/**
 * The all-time figures of the Overview: the kept totals of 'all', with the median times kept beside them, and the one
 * run row behind the priciest epic. No run is counted here and nothing is kept in memory, so a merge shows in the next answer.
 */
@Injectable()
export class AllTimeFactsService {
  constructor(private readonly reads: FigureReads) {}

  async of(): Promise<AllTimeFacts> {
    const [kept] = await this.reads.totals(['all']);
    const epic = kept?.priciestEpicKey ? await this.reads.priciestEpic(kept.priciestEpicKey) : null;
    return {
      firstTry: { merged: kept?.merged ?? 0, firstTry: kept?.firstTry ?? 0 },
      epics: epicsOf(kept, epic),
      times: { taskMs: kept?.taskMedianMs ?? null, epicMs: kept?.epicMedianMs ?? null },
      units: unitsOf(kept),
    };
  }
}

/** The tasks and the epics merged, from the kept totals of 'all' and their kept medians. */
function unitsOf(kept: TotalsRow | undefined): RangeUnits {
  return { tasks: taskUnitsOf(kept), epics: epicUnitsOf(kept) };
}

function taskUnitsOf(kept: TotalsRow | undefined): RangeUnits['tasks'] {
  return {
    count: kept?.merged ?? 0,
    usd: kept?.mergedTaskUsd ?? 0,
    firstTry: kept?.firstTry ?? 0,
    medianCents: kept?.taskMedianCents ?? null,
    medianMs: kept?.taskMedianMs ?? null,
  };
}

function epicUnitsOf(kept: TotalsRow | undefined): RangeUnits['epics'] {
  return {
    count: kept?.epicsMerged ?? 0,
    usd: kept?.epicUsd ?? 0,
    medianCents: kept?.epicMedianCents ?? null,
    medianMs: kept?.epicMedianMs ?? null,
    medianTasks: kept?.epicMedianTasks ?? null,
  };
}

/** What the merged epics and tasks cost on average, and the priciest epic. */
function epicsOf(
  kept: TotalsRow | undefined,
  epic: Awaited<ReturnType<FigureReads['priciestEpic']>>,
): AllTimeFacts['epics'] {
  const taskCount = kept?.merged ?? 0;
  const epicCount = kept?.epicsMerged ?? 0;
  return {
    epicCount,
    taskCount,
    averageEpicUsd: epicCount === 0 ? 0 : (kept?.epicUsd ?? 0) / epicCount,
    averageTaskUsd: taskCount === 0 ? 0 : (kept?.mergedTaskUsd ?? 0) / taskCount,
    priciest: epic && { ...epic, usd: kept?.priciestEpicUsd ?? 0 },
  };
}
