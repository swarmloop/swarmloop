import { Injectable, Logger } from '@nestjs/common';
import type { StatsView } from '../../contract/api';
import { Clock } from '../../core/clock';
import { PhaseTimes, SLOW_MS } from '../../core/output/phase-times';
import { FigureReads } from '../../history/kept-figures/figure-reads';
import type { StatsMedians } from '../../history/stats/range-medians';
import { rangeRunsOf } from '../../history/stats/range-runs';
import { StatsRepository } from '../../history/stats/stats.repository';
import { untitledRunIds } from '../run-view/run-title';
import { buildStats, rangeDays, rangeStart, type StatsRange } from './stats';

/** Reads the medians of a range, or hands back the ones held from the last read of the same range. */
type MediansRead = (since: string | null, read: () => Promise<StatsMedians>) => Promise<StatsMedians>;

/** The Stats report of one query: the one read and build that the route and the live push share. It reads only kept numbers. */
@Injectable()
export class StatsReport {
  private readonly logger = new Logger(StatsReport.name);

  constructor(
    private readonly figures: FigureReads,
    private readonly stats: StatsRepository,
    private readonly clock: Clock,
  ) {}

  /**
   * The report of the last `days` local days; a read slower than the limit is logged with its phases. `hold` reads the
   * medians of the range through the caller's kept copy; without one they are read each time.
   */
  async report(
    { days, tz }: { days: number; tz: number },
    hold: MediansRead = (_since, read) => read(),
  ): Promise<StatsView> {
    const range: StatsRange = { days, tzOffset: tz };
    const phases = new PhaseTimes(this.clock);
    const now = this.clock.now();
    const since = rangeStart(now, range);
    const { first, quarters } = await phases.time('quarters', async () => {
      const found = await this.figures.firstTimes();
      // From the range's first day on, or every row for all time, whatever the day: the splits count every row of it, the days only theirs.
      const from = range.days > 0 ? rangeDays(now, range, found).from : undefined;
      return { first: found, quarters: await this.figures.quarters({ from, tzOffset: tz, unit: 'day' }) };
    });
    const { runs, medians } = await phases.time('runs', async () => ({
      runs: rangeRunsOf(await this.figures.runRows(since), await this.stats.runNames(since)),
      medians: await hold(since, () => this.stats.mediansOf(since, tz)),
    }));
    const stalls = await phases.time('stalls', () => this.stats.stallsSince(since));
    const requirements = await phases.time('documents', () => this.stats.requirementsOf(untitledRunIds(runs)));
    const view = await phases.time('build', () =>
      Promise.resolve(buildStats({ first, quarters, runs, stalls, medians }, now, range, requirements)),
    );
    if (phases.took() > SLOW_MS) {
      this.logger.warn(`GET /stats took ${phases.took()} ms: ${phases.line()}`);
    }
    return view;
  }
}
