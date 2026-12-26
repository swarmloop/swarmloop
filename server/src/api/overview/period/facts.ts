import type { OverviewFacts } from '../../../contract/api';
import type { RangeUnits } from '../../../history/kept-figures/units/unit-reads';
import { round } from '../../stats/groups';
import { epicMs } from '../../stats/units';

const HOUR_DECIMALS = 10;
const MS_PER_HOUR = 3_600_000;

/** The tasks merged, and how many merged with no return. */
export interface FirstTryRow {
  merged: number;
  firstTry: number;
}

/** The priciest epic of all time. */
interface PriciestEpicRow {
  key: string;
  title: string;
  tasks: number;
  createdAt: string;
  doneAt: string | null;
  returns: number;
  usd: number;
}

/** The all-time figures of the epics and the tasks merged. */
interface EpicFactsRow {
  epicCount: number;
  taskCount: number;
  averageEpicUsd: number;
  averageTaskUsd: number;
  priciest: PriciestEpicRow | null;
}

/** The all-time figures: the kept totals of 'all', the priciest epic's run row and the two median times. */
export interface AllTimeFacts {
  firstTry: FirstTryRow;
  epics: EpicFactsRow;
  /** The median time of a task and of an epic, by the definitions of the units module. */
  times: { taskMs: number | null; epicMs: number | null };
  /** The tasks and the epics merged, all time, as the units of a range count them: the kept totals and medians. */
  units: RangeUnits;
}

/** The three facts: the first-try share of the range against all time, what an epic costs in tasks, and the priciest epic. */
export function factsOf(inRange: { merged: number; firstTry: number }, allTime: AllTimeFacts): OverviewFacts {
  const { firstTry, epics, times } = allTime;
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
            epicMs: times.epicMs ?? 0,
            taskMs: times.taskMs ?? 0,
          }
        : null,
    priciestEpic: epics.priciest && {
      key: epics.priciest.key,
      title: epics.priciest.title,
      tasks: epics.priciest.tasks,
      hours: Math.round(((epicMs(epics.priciest) ?? 0) / MS_PER_HOUR) * HOUR_DECIMALS) / HOUR_DECIMALS,
      returns: epics.priciest.returns,
      usd: round(epics.priciest.usd),
    },
  };
}
