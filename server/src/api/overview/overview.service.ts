import { Injectable } from '@nestjs/common';
import type { OverviewRange, OverviewView, RunsView } from '../../contract/api';
import { Clock } from '../../core/clock';
import { RunRepository } from '../../history/runs/run.repository';
import { activeMilestonesOf } from '../../history/stats/milestone-tasks';
import { StatsRepository, type StatsRows } from '../../history/stats/stats.repository';
import { localDay } from '../done-lately/local-day';
import { bucketsOf } from '../stats/counting';
import { returnsOf } from '../stats/returns';
import { rangeStart } from '../stats/stats';
import { AllTimeFactsService } from './all-time-facts';
import { factsOf, firstTryOf } from './period/facts';
import { moneyOf } from './period/money';
import { periodOf, RANGE_DAYS, windowOf, type CountWindow } from './period/period';
import { sourcesOf } from './period/sources';
import { mergedTaskIds, unitsOfValues, unitValuesOf } from './period/units';
import { runningNow } from './progress/running-now';
import { whereWeAre } from './progress/where-we-are';

/** The return rows recorded inside the window's days: a return counts when it is recorded. */
function returnsIn(loops: StatsRows['loops'], window: CountWindow): StatsRows['loops'] {
  return loops.filter(({ createdAt }) => {
    const day = localDay(createdAt, window.tzOffset);
    return day >= window.from && day <= window.to;
  });
}

/**
 * The runs the units and the first-try fact count: the top-level runs done in the range, whenever they were created,
 * and their subtasks, the same runs whose merges the period counts.
 */
function mergedInRange({ runs, doneRuns }: Pick<StatsRows, 'runs' | 'doneRuns'>): StatsRows['runs'] {
  const done = new Set(doneRuns.map(({ id }) => id));
  return runs.filter(
    (run) =>
      done.has(run.id) || (run.parentRunId !== undefined && run.parentRunId !== null && done.has(run.parentRunId)),
  );
}

/** The Overview's answer for one range and time zone, from what one request reads of each table. */
@Injectable()
export class OverviewService {
  constructor(
    private readonly clock: Clock,
    private readonly stats: StatsRepository,
    private readonly allTime: AllTimeFactsService,
    private readonly runs: RunRepository,
  ) {}

  /**
   * Where we are, Running now and the period's parts; the running work and the tasks' state come from `view`. Each table
   * is read in one statement, and every part counts from those rows; the all-time figures are kept, not read.
   */
  async answer(view: RunsView, range: OverviewRange, tzOffset: number): Promise<OverviewView> {
    const now = this.clock.now();
    const rows = await this.stats.counted(rangeStart(now, { days: RANGE_DAYS[range], tzOffset }), {
      mergedRuns: true,
      activeMilestones: true,
    });
    const [allTime, durations] = await Promise.all([
      this.allTime.of(view),
      this.runs.durationByRun(undefined, rows.durationRows),
    ]);
    const window = windowOf(rows, range, now, tzOffset);
    // What each run's steps cost; no planner turn is in a run's cost.
    const runUsd = new Map<number, number>();
    for (const { runId, usd } of rows.steps) runUsd.set(runId, (runUsd.get(runId) ?? 0) + usd);
    const turnUsd = new Map<number, number>();
    for (const { milestoneId, usd } of rows.turns) {
      if (milestoneId !== null) turnUsd.set(milestoneId, (turnUsd.get(milestoneId) ?? 0) + usd);
    }
    const merged = mergedInRange(rows);
    return {
      range,
      running: runningNow(view.runs),
      milestones: whereWeAre(activeMilestonesOf(rows.tasks), new Map(view.runs.map((run) => [run.key, run])), turnUsd),
      period: periodOf(bucketsOf(rows, window), window, now),
      units: unitsOfValues(
        unitValuesOf(merged, {
          usdOf: (id) => runUsd.get(id) ?? 0,
          workMsOf: (id) => durations.get(id) ?? 0,
        }),
      ),
      returns: sourcesOf(returnsOf(returnsIn(rows.loops, window)).reasons),
      money: moneyOf(rows, window),
      // A task is first try when none of its returns, recorded whenever, was sent back: all its loop rows are read.
      facts: factsOf(firstTryOf(mergedTaskIds(merged), rows.loops), allTime),
    };
  }
}
