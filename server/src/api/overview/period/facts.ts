import type { OverviewFacts } from '../../../contract/api';
import type { EpicFactsRow, FirstTryRow } from '../../../history/stats/facts.repository';
import type { StatsLoopRow } from '../../../history/stats/stats.repository';
import { isReturn } from '../../stats/counting';
import { round } from '../../stats/groups';

const HOUR_DECIMALS = 10;

/** The all-time figures of FactsRepository. */
export interface AllTimeFacts {
  firstTry: FirstTryRow;
  epics: EpicFactsRow;
}

/**
 * The tasks merged in the range, and those among them with no return of their own. A relaunch after a rebase is no loop
 * row, and the watches and the stall are no return, so a task with only those merged on the first try.
 */
export function firstTryOf(
  taskIds: number[],
  loops: Pick<StatsLoopRow, 'runId' | 'counter'>[],
): { merged: number; firstTry: number } {
  const returned = new Set(loops.filter(isReturn).map((loop) => loop.runId));
  return { merged: taskIds.length, firstTry: taskIds.filter((id) => !returned.has(id)).length };
}

/** The three facts: the first-try share of the range against all time, what an epic costs in tasks, and the priciest epic. */
export function factsOf(inRange: { merged: number; firstTry: number }, allTime: AllTimeFacts): OverviewFacts {
  const { firstTry, epics } = allTime;
  const epicUsd = round(epics.averageEpicUsd);
  const taskUsd = round(epics.averageTaskUsd);
  return {
    firstTry: {
      ...inRange,
      allTimeOneIn: firstTry.firstTry > 0 ? Math.round(firstTry.merged / firstTry.firstTry) : null,
    },
    epicInTasks:
      epics.epicCount > 0 && epics.taskCount > 0 && taskUsd > 0
        ? {
            ratio: Math.round((epics.averageEpicUsd / epics.averageTaskUsd) * 10) / 10,
            epicUsd,
            taskUsd,
            epicMs: epics.medianEpicMs ?? 0,
            taskMs: epics.medianTaskMs ?? 0,
          }
        : null,
    priciestEpic: epics.priciest && {
      ...epics.priciest,
      hours: Math.round(epics.priciest.hours * HOUR_DECIMALS) / HOUR_DECIMALS,
      usd: round(epics.priciest.usd),
    },
  };
}
