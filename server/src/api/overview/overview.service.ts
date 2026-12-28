import { Injectable } from '@nestjs/common';
import type { OverviewView, RunsView } from '../../contract/api';
import { Clock } from '../../core/clock';
import { FigureReads } from '../../history/kept-figures/figure-reads';
import { localDay } from '../../core/runtime/local-day';
import { OverviewFigures } from './figures/overview-figures';
import { isRunningTopLevel } from './scopes/running-now';
import { kindsOfTotals } from './milestones/milestone-sums';
import { BacklogFacts, type HeldBacklogFacts } from './scopes/backlog-facts';

/** The first day the quarter rows are read from: before any run. */
const EVERY_DAY = '1970-01-01';

/** The keys of the runs working now in `view`: the top-level runs that are running. */
export const workingKeysOf = (view: RunsView): string[] => view.runs.filter(isRunningTopLevel).map(({ key }) => key);

/** The Overview's answer for one time zone, from kept numbers only. */
@Injectable()
export class OverviewService {
  constructor(
    private readonly clock: Clock,
    private readonly reads: FigureReads,
    private readonly backlogs: BacklogFacts,
  ) {}

  /**
   * The figures of a viewer at `tzOffset`: the first times that bound the days, the quarter rows of every day from the
   * first one to today, the returns of the runs working now in `view`, and the task rows of `facts`.
   */
  async figuresOf(
    tzOffset: number,
    facts: Pick<HeldBacklogFacts, 'tasks' | 'settled' | 'milestoneFigures'>,
    view: RunsView,
  ): Promise<OverviewFigures> {
    const now = this.clock.now();
    const [first, quarters, sentBack] = await Promise.all([
      this.reads.firstTimes(),
      this.reads.quarters({ from: EVERY_DAY, to: localDay(now, tzOffset), tzOffset, unit: 'day' }),
      this.reads.returnsOf(workingKeysOf(view)),
    ]);
    return OverviewFigures.of(
      {
        first,
        quarters,
        figures: { milestones: facts.milestoneFigures },
        sentBack,
        tasks: facts.tasks,
        settled: facts.settled,
      },
      tzOffset,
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
      figures: { milestones: facts.milestoneFigures },
      sentBack,
      tasks: facts.tasks,
      settled: facts.settled,
      milestoneKinds: kindsOfTotals(
        facts.totals,
        facts.milestones.map(({ id }) => id),
      ),
    };
    return OverviewFigures.of(reading, 0, this.clock.now());
  }

  /** The Overview's answer for a viewer's time zone: the held facts are read again, the running work comes from `view`. */
  async answer(view: RunsView, tz: number): Promise<OverviewView> {
    const facts = await this.backlogs.reread();
    const figures = await this.figuresOf(tz, facts, view);
    return figures.answer(view, facts, this.clock.now());
  }
}
