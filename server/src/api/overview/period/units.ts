import type { OverviewUnits } from '../../../contract/api';
import type { RangeUnits } from '../../../history/kept-figures/units/unit-reads';
import { round } from '../../stats/groups';

const average = (usd: number, count: number): number => (count === 0 ? 0 : round(usd / count));

/** The counts, averages and medians of the tasks and the epics merged in a range, as the database worked them out. */
export function unitsOfRange({ tasks, epics }: RangeUnits): OverviewUnits {
  return {
    tasks: {
      count: tasks.count,
      averageUsd: average(tasks.usd, tasks.count),
      medianUsd: (tasks.medianCents ?? 0) / 100,
      medianMs: tasks.medianMs ?? 0,
    },
    epics: {
      count: epics.count,
      medianTasks: epics.medianTasks ?? 0,
      averageUsd: average(epics.usd, epics.count),
      medianUsd: (epics.medianCents ?? 0) / 100,
      medianMs: epics.medianMs ?? 0,
    },
  };
}
