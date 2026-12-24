import { Injectable } from '@nestjs/common';
import type { OverviewRange, OverviewView, RunsView } from '../../contract/api';
import { Clock } from '../../core/clock';
import { StatsRepository } from '../../history/stats/stats.repository';
import { rangeStart } from '../stats/stats';
import { AllTimeFactsService } from './all-time-facts';
import { OverviewFigures } from './figures/overview-figures';
import { RANGE_DAYS } from './period/period';
import { BacklogFacts } from './scopes/backlog-facts';

/** The Overview's answer for one range and time zone, from what one request reads of each table. */
@Injectable()
export class OverviewService {
  constructor(
    private readonly clock: Clock,
    private readonly stats: StatsRepository,
    private readonly allTime: AllTimeFactsService,
    private readonly backlogs: BacklogFacts,
  ) {}

  /** The figures of a range and time zone, counted at once from one read of each table. */
  async figuresOf(range: OverviewRange, tzOffset: number): Promise<OverviewFigures> {
    const now = this.clock.now();
    const floor = await this.stats.turnFloor();
    const rows = await this.stats.counted(rangeStart(now, { days: RANGE_DAYS[range], tzOffset }), {
      mergedRuns: true,
      milestones: true,
    });
    return OverviewFigures.count(rows, { range, tzOffset }, now, floor);
  }

  /**
   * Where we are, Running now and the period's parts; the running work and the tasks' state come from `view`. Each table
   * is read in one statement, and every part counts from those rows; the all-time figures are kept, not read.
   */
  async answer(view: RunsView, range: OverviewRange, tzOffset: number): Promise<OverviewView> {
    const figures = await this.figuresOf(range, tzOffset);
    const facts = await this.backlogs.reread();
    const blockCosts = await this.backlogs.blockCostsOf(figures, facts);
    return figures.answer(view, await this.allTime.of(view), facts, this.clock.now(), blockCosts);
  }
}
