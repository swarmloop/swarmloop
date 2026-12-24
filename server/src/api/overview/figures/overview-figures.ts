import type { OverviewBlock, OverviewRange, OverviewScope, OverviewView, RunsView } from '../../../contract/api';
import type { QuarterRow, RunFiguresRow } from '../../../history/kept-figures/figure-reads';
import { activeMilestonesOf, type StatsTaskRow } from '../../../history/stats/milestone-tasks';
import type { MilestoneCost } from '../../../pipeline/backlog/milestone-cost';
import { localDay } from '../../done-lately/local-day';
import { keptBucketsOf } from '../../stats/counting';
import { keptReasonsOf } from '../../stats/returns';
import { rangeStart } from '../../stats/stats';
import { kindsOfQuarters, MICRO, MilestoneSums, type ReturnKinds } from '../milestones/milestone-sums';
import { whereWeAre } from '../progress/where-we-are';
import { runningNow } from '../progress/running-now';
import type { BacklogFactsRead } from '../scopes/backlog-facts';
import { factsOf, type AllTimeFacts } from '../period/facts';
import { moneyOf } from '../period/money';
import { periodOf, RANGE_DAYS, windowOf, type CountWindow, type FirstTimes } from '../period/period';
import { sourcesOf } from '../period/sources';
import { mergedRunsOf, unitsOfValues, unitValuesOf, type UnitValues } from '../period/units';
import type { CostRange } from './range-costs';
import { answerScopes, blocksByMilestone, type BlockParts, type BlockReads } from './scope-blocks';

/**
 * What one reading gives: the times that bound the days, the window's quarter rows, the runs of the range and the tasks'
 * rows. A reading of the backlogs' figures has no quarter rows and gives the milestones' returns by kind from their totals.
 */
export interface FiguresReading {
  first: FirstTimes;
  quarters: QuarterRow[];
  runs: RunFiguresRow[];
  tasks: StatsTaskRow[];
  milestoneKinds?: ReadonlyMap<number, ReturnKinds>;
}

const micro = (usd: number): number => Math.round(usd * MICRO) / MICRO;

/** The counts of the quarter rows added key by key. */
function addedCounts(rows: Pick<QuarterRow, 'reasons'>[]): Record<string, number> {
  const added: Record<string, number> = {};
  for (const { reasons } of rows) {
    for (const [key, count] of Object.entries(reasons)) added[key] = (added[key] ?? 0) + count;
  }
  return added;
}

/**
 * The Overview's figures for one query, worked out from one reading of kept numbers: the quarter rows of the window, the
 * runs' own figures and the tasks' rows. Nothing is counted from step, loop, turn, event or document rows, and nothing is
 * kept between answers.
 */
export class OverviewFigures {
  private readonly runsByKey: ReadonlyMap<string, RunFiguresRow>;
  private readonly window: CountWindow;
  private readonly windowRows: QuarterRow[];
  private readonly units: UnitValues;
  private readonly milestones: MilestoneSums;

  private constructor(
    private readonly reading: FiguresReading,
    private readonly query: { range: OverviewRange; tzOffset: number; since: string | null; to: string },
    now: number,
  ) {
    const { range, tzOffset } = query;
    this.window = windowOf(reading.first, range, now, tzOffset);
    const keys = new Set(keptBucketsOf(reading.quarters, this.window).map(({ key }) => key));
    this.windowRows = reading.quarters.filter(({ key }) => keys.has(key));
    this.units = unitValuesOf(mergedRunsOf(reading.runs, query.since));
    this.milestones = MilestoneSums.from({
      kinds: reading.milestoneKinds ?? kindsOfQuarters(this.windowRows),
      units: this.units,
      runs: reading.runs,
    });
    this.runsByKey = new Map(reading.runs.map((run) => [run.key, run]));
  }

  /** The figures of `range` for a viewer at `tzOffset`, worked out from `reading` as of `now`. */
  static of(reading: FiguresReading, query: { range: OverviewRange; tzOffset: number }, now: number): OverviewFigures {
    const { range, tzOffset } = query;
    const since = rangeStart(now, { days: RANGE_DAYS[range], tzOffset });
    return new OverviewFigures(reading, { range, tzOffset, since, to: localDay(now, tzOffset) }, now);
  }

  /** The block of each of `reads.milestones` by id, for `now`: a milestone with no task rows gets a zero one. */
  blocksByMilestone(now: number, reads: BlockReads): Map<number, OverviewBlock> {
    return blocksByMilestone(this.blockParts(), now, reads);
  }

  /** The returns kept for a run and its subtasks: its sent-back count; 0 for a run the range does not list. */
  sentBackOf(runKey: string): number {
    const run = this.runsByKey.get(runKey);
    return run ? run.returns + run.subtasksReturns : 0;
  }

  /** What the blocks' costs are read for: this range and its task rows. */
  get costRange(): CostRange {
    const { since, to, tzOffset } = this.query;
    return { since, to, tzOffset, tasks: this.reading.tasks };
  }

  /** The scopes of the answer: the milestones' blocks from the sums, the one estimate from the facts. */
  scopesOf(
    view: RunsView,
    facts: BacklogFactsRead,
    now: number,
    costs: ReadonlyMap<number, MilestoneCost>,
  ): OverviewScope[] {
    return answerScopes(this.blockParts(), { view, facts, now, costs, sentBackOf: (key) => this.sentBackOf(key) });
  }

  /** Where we are: the active milestone of each backlog with its tasks, from the task rows and the kept costs. */
  milestonesOf(view: RunsView, facts: BacklogFactsRead): OverviewView['milestones'] {
    return whereWeAre(
      activeMilestonesOf(this.reading.tasks),
      new Map(view.runs.map((run) => [run.key, run])),
      facts.costs,
    );
  }

  /**
   * The Overview's answer for `now`. The milestones' blocks show `blockCosts`, their cost over the range; Where we are
   * shows the facts' cost of the whole milestone.
   */
  answer(
    view: RunsView,
    allTime: AllTimeFacts,
    facts: BacklogFactsRead,
    now: number,
    blockCosts: ReadonlyMap<number, MilestoneCost> = facts.costs,
  ): OverviewView {
    const counted = keptBucketsOf(this.windowRows, this.window).map((bucket) => ({
      ...bucket,
      usd: micro(bucket.usd),
    }));
    const money = moneyOf(this.windowRows);
    const tasks = this.units.tasks;
    return {
      range: this.query.range,
      running: runningNow(view.runs),
      milestones: this.milestonesOf(view, facts),
      period: periodOf(counted, this.window, now),
      units: unitsOfValues(this.units),
      returns: sourcesOf(keptReasonsOf(addedCounts(this.windowRows))),
      money: {
        reviewers: micro(money.reviewers),
        code: micro(money.code),
        planning: micro(money.planning),
        backlogPlanner: micro(money.backlogPlanner),
      },
      facts: factsOf({ merged: tasks.length, firstTry: tasks.filter(({ returns }) => returns === 0).length }, allTime),
      scopes: this.scopesOf(view, facts, now, blockCosts),
    };
  }

  private blockParts(): BlockParts {
    return { tasks: this.reading.tasks, milestones: this.milestones };
  }
}
