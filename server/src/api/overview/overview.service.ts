import { Injectable } from '@nestjs/common';
import type { OverviewRange, OverviewView, RunsView } from '../../contract/api';
import { Clock } from '../../core/clock';
import { FigureReads } from '../../history/kept-figures/figure-reads';
import { NO_UNITS, UnitReads, type RangeRunFigures } from '../../history/kept-figures/units/unit-reads';
import { localDay } from '../../core/runtime/local-day';
import { rangeStart } from '../stats/stats';
import { AllTimeFactsService } from './all-time-facts';
import type { AllTimeFacts } from './period/facts';
import { OverviewFigures } from './figures/overview-figures';
import { isRunningTopLevel } from './progress/running-now';
import { kindsOfTotals } from './milestones/milestone-sums';
import { RANGE_DAYS } from './period/period';
import { BacklogFacts, type HeldBacklogFacts } from './scopes/backlog-facts';

/** The first day the quarter rows of every range are read from: before any run. */
const EVERY_DAY = '1970-01-01';

/** The keys of the runs working now in `view`: the top-level runs that are running. */
export const workingKeysOf = (view: RunsView): string[] => view.runs.filter(isRunningTopLevel).map(({ key }) => key);

/** The Overview's answer for one range and time zone, from kept numbers only. */
@Injectable()
export class OverviewService {
  constructor(
    private readonly clock: Clock,
    private readonly reads: FigureReads,
    private readonly units: UnitReads,
    private readonly allTime: AllTimeFactsService,
    private readonly backlogs: BacklogFacts,
  ) {}

  /** The start of a range for a viewer's offset now; null for all time. */
  sinceOf(range: OverviewRange, tzOffset: number): string | null {
    return rangeStart(this.clock.now(), { days: RANGE_DAYS[range], tzOffset });
  }

  /** What the database counts over the runs of a range from `since` on, the counts and medians of the whole range included. */
  unitsSince(since: string): Promise<RangeRunFigures> {
    return this.units.of(since, { whole: true });
  }

  /** All time is not counted: it is the kept totals and medians of 'all' and the milestones' figures the held facts keep. */
  keptUnits(allTime: Pick<AllTimeFacts, 'units'>, facts: Pick<HeldBacklogFacts, 'milestoneFigures'>): RangeRunFigures {
    return {
      units: allTime.units,
      milestones: facts.milestoneFigures,
      settled: [],
      sentBack: new Map(),
      shapes: new Map(),
    };
  }

  /**
   * The figures of a range and time zone: the quarter rows of its days for the viewer's offset, what the database counts
   * over the runs of the range (`units`, counted here when not given), what the milestones' runs spent in it, the returns of
   * the runs working now in `view`, and the task rows of `facts`. `units` is what the database counts over the runs of the range.
   */
  async figuresOf(
    range: OverviewRange,
    tzOffset: number,
    facts: Pick<HeldBacklogFacts, 'tasks' | 'settled'>,
    view: RunsView,
    units: RangeRunFigures,
  ): Promise<OverviewFigures> {
    const now = this.clock.now();
    const since = rangeStart(now, { days: RANGE_DAYS[range], tzOffset });
    const [first, quarters, spent, sentBack] = await Promise.all([
      this.reads.firstTimes(),
      this.reads.quarters({
        from: since === null ? EVERY_DAY : localDay(since, tzOffset),
        to: localDay(now, tzOffset),
        tzOffset,
        unit: range === 'day' ? 'hour' : 'day',
      }),
      since === null ? new Map<number, number>() : this.units.spentIn(since),
      this.reads.returnsOf(since, workingKeysOf(view)),
    ]);
    return OverviewFigures.of(
      { first, quarters, figures: units, sentBack, spent, tasks: facts.tasks, settled: facts.settled },
      { range, tzOffset },
      now,
    );
  }

  /**
   * The figures of the backlogs' scopes and milestone blocks: what the database counted over each milestone's runs and
   * the milestones' kept totals that the facts hold, and no quarter row, because nothing there is cut by the day.
   * `sentBack` is the returns of the runs working now by key.
   */
  backlogFiguresOf(
    facts: Pick<HeldBacklogFacts, 'tasks' | 'settled' | 'milestones' | 'totals' | 'milestoneFigures'>,
    sentBack: ReadonlyMap<string, number>,
  ): OverviewFigures {
    const reading = {
      first: { firstRunAt: null, plannerAt: null },
      quarters: [],
      figures: { units: NO_UNITS, milestones: facts.milestoneFigures },
      sentBack,
      spent: new Map<number, number>(),
      tasks: facts.tasks,
      settled: facts.settled,
      milestoneKinds: kindsOfTotals(
        facts.totals,
        facts.milestones.map(({ id }) => id),
      ),
    };
    return OverviewFigures.of(reading, { range: 'all', tzOffset: 0 }, this.clock.now());
  }

  /** Where we are, Running now and the period's parts; the running work comes from `view`, the rest from kept numbers. */
  async answer(view: RunsView, range: OverviewRange, tzOffset: number, units?: RangeRunFigures): Promise<OverviewView> {
    const facts = await this.backlogs.reread();
    const allTime = await this.allTime.of();
    const since = this.sinceOf(range, tzOffset);
    const counted = units ?? (since === null ? this.keptUnits(allTime, facts) : await this.unitsSince(since));
    const figures = await this.figuresOf(range, tzOffset, facts, view, counted);
    const blockCosts = await this.backlogs.blockCostsOf(figures, facts);
    return figures.answer(view, allTime, facts, this.clock.now(), blockCosts);
  }
}
