import { Injectable } from '@nestjs/common';
import type { OverviewRange, OverviewView, RunsView } from '../../contract/api';
import { Clock } from '../../core/clock';
import { FigureReads, type RunFiguresRow } from '../../history/kept-figures/figure-reads';
import { milestoneScope } from '../../history/kept-figures/figure-writes';
import { localDay } from '../done-lately/local-day';
import { rangeStart } from '../stats/stats';
import { AllTimeFactsService } from './all-time-facts';
import { OverviewFigures } from './figures/overview-figures';
import { kindsOfTotals } from './milestones/milestone-sums';
import { RANGE_DAYS } from './period/period';
import { BacklogFacts, type HeldBacklogFacts } from './scopes/backlog-facts';

/** The first day the quarter rows of every range are read from: before any run. */
const EVERY_DAY = '1970-01-01';

/**
 * The held run rows the figures of a range count, as `FigureReads.runRows` reads them: a run created or done at
 * `since` or later, or whose top-level run (its parent, else itself) was done then; every run for a null `since`. A run
 * with no done time never matches by it. `backlogIds` leaves the runs of other backlogs out, none for an empty list.
 * The rows keep the order they are held in, by id.
 */
export function runsInRange(
  runs: readonly RunFiguresRow[],
  since: string | null,
  backlogIds?: readonly number[],
): RunFiguresRow[] {
  const doneAtOf = new Map(runs.map(({ id, doneAt }) => [id, doneAt]));
  const doneSince = (doneAt: string | null | undefined): boolean =>
    since !== null && doneAt !== null && doneAt !== undefined && doneAt >= since;
  return runs.filter(
    (run) =>
      (backlogIds === undefined || (run.backlogId !== null && backlogIds.includes(run.backlogId))) &&
      (since === null ||
        run.createdAt >= since ||
        doneSince(run.doneAt) ||
        doneSince(doneAtOf.get(run.parentRunId ?? run.id))),
  );
}

/** The Overview's answer for one range and time zone, from kept numbers only. */
@Injectable()
export class OverviewService {
  constructor(
    private readonly clock: Clock,
    private readonly reads: FigureReads,
    private readonly allTime: AllTimeFactsService,
    private readonly backlogs: BacklogFacts,
  ) {}

  /**
   * The figures of a range and time zone: the quarter rows of its days for the viewer's offset, and the runs' own rows
   * and the task rows of `facts`. `backlogIds` limits the quarter rows and the runs to those backlogs.
   */
  async figuresOf(
    range: OverviewRange,
    tzOffset: number,
    facts: Pick<HeldBacklogFacts, 'tasks' | 'runs'>,
    backlogIds?: readonly number[],
  ): Promise<OverviewFigures> {
    const now = this.clock.now();
    const since = rangeStart(now, { days: RANGE_DAYS[range], tzOffset });
    const [first, quarters] = await Promise.all([
      this.reads.firstTimes(),
      this.reads.quarters({
        from: since === null ? EVERY_DAY : localDay(since, tzOffset),
        to: localDay(now, tzOffset),
        tzOffset,
        unit: range === 'day' ? 'hour' : 'day',
        backlogIds,
      }),
    ]);
    const runs = runsInRange(facts.runs, since, backlogIds);
    return OverviewFigures.of({ first, quarters, runs, tasks: facts.tasks }, { range, tzOffset }, now);
  }

  /**
   * The figures of the backlogs' scopes and milestone blocks, for the backlogs with these ids or every one: the held
   * runs' own rows and the milestones' kept totals, and no quarter row, because nothing there is cut by the day.
   */
  async backlogFiguresOf(
    facts: Pick<HeldBacklogFacts, 'tasks' | 'milestones' | 'runs'>,
    backlogIds?: readonly number[],
  ): Promise<OverviewFigures> {
    const milestoneIds = facts.milestones.map(({ id }) => id);
    const totals = await this.reads.totals(milestoneIds.map(milestoneScope));
    const reading = {
      first: { firstRunAt: null, plannerAt: null },
      quarters: [],
      runs: runsInRange(facts.runs, null, backlogIds),
      tasks: facts.tasks,
      milestoneKinds: kindsOfTotals(totals, milestoneIds),
    };
    return OverviewFigures.of(reading, { range: 'all', tzOffset: 0 }, this.clock.now());
  }

  /** Where we are, Running now and the period's parts; the running work comes from `view`, the rest from kept numbers. */
  async answer(view: RunsView, range: OverviewRange, tzOffset: number): Promise<OverviewView> {
    const facts = await this.backlogs.reread();
    const figures = await this.figuresOf(range, tzOffset, facts);
    const blockCosts = await this.backlogs.blockCostsOf(figures, facts);
    return figures.answer(view, await this.allTime.of(facts.runs), facts, this.clock.now(), blockCosts);
  }
}
