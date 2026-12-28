import { Injectable, Logger } from '@nestjs/common';
import type { StatsPage, StatsRangeWord, StatsRows, StatsRowsQuery } from '../../../contract/views/stats';
import { Clock } from '../../../core/clock';
import { PhaseTimes, SLOW_MS } from '../../../core/output/phase-times';
import { localDay } from '../../../core/runtime/local-day';
import { FigureReads, type QuarterRow } from '../../../history/kept-figures/figure-reads';
import type { PeriodFigures, PeriodTotals } from '../../../history/stats/page/period-figures';
import { StatsPageRepository } from '../../../history/stats/page/repository';
import { StatsRepository, type StatsStallRow } from '../../../history/stats/stats.repository';
import { untitledRunIds, viewTitle } from '../../run-view/run-title';
import { keptBucketsOf, localHour, totalOf } from '../counting';
import { limited } from '../groups';
import { backOf, checkCommandsOf, moneyBreakdown } from './breakdowns';
import { CheckNames, type NamesRead } from './check-names';
import type { PeriodRead } from './held';
import { periodWindows, runRowsInputOf, statsRowsOf, type PeriodWindows } from './rows';

type Unit = PeriodFigures['tasks'];
type BucketUnit = 'hour' | 'day';
type Spend = ReturnType<typeof keptBucketsOf>;
type Named = { id: number; key: string; title: string | null; prompt?: string | null };

/** One period's totals as the figures compare them: its spend, its server stalls and the statement's figures. */
interface Totals {
  spent: number;
  stalls: number;
  figures: PeriodFigures;
}

/** The reads a report may hold: a period's figures by slot and window, and the names of its check commands. */
export interface StatsHold {
  period: PeriodRead;
  names: NamesRead;
}

/** Reads everything straight from the database, when no held copy is kept. */
const READ_DIRECTLY: StatsHold = {
  period: (_slot, _window, read) => read(),
  names: (_commands, read) => read(),
};

const sumOf = <Row>(rows: Row[], of: (row: Row) => number): number => rows.reduce((sum, row) => sum + of(row), 0);

/** The spend and stalls of the period before, which the statement reads for that period alone. */
function totalsOf(before: PeriodFigures): PeriodTotals {
  if (before.totals === null) throw new Error('the period before was read without its spend and stalls');
  return before.totals;
}

/** The share of a unit's finished units that nothing sent back, or null with none finished. */
function shareOf(count: number, finished: number): number | null {
  return finished > 0 ? count / finished : null;
}

/** The label of a bucket: the hour `HH` of a quarter key `YYYY-MM-DDTHH`, or the day as it is. */
function labelOf(key: string, unit: BucketUnit): string {
  return unit === 'hour' ? key.slice(11) : key;
}

/** The earliest of the given instants; null when none is given. */
function earliestOf(times: (string | null)[]): string | null {
  const found = times.filter((at): at is string => at !== null);
  if (found.length === 0) return null;
  return found.reduce((a, b) => (Date.parse(a) <= Date.parse(b) ? a : b));
}

/** Whether the period before is compared: it exists, and it does not start before the first run or planner turn. */
function comparedOf(windows: PeriodWindows, earliest: string | null): boolean {
  return windows.previous !== null && earliest !== null && Date.parse(windows.previous.fromUtc) >= Date.parse(earliest);
}

/** The server stalls that began in each bucket, keyed by the bucket's label. */
function stallCountsOf(stalls: StatsStallRow[], tzOffset: number, unit: BucketUnit): Map<string, number> {
  const counts = new Map<string, number>();
  for (const { startedAt } of stalls) {
    const key = unit === 'hour' ? labelOf(localHour(startedAt, tzOffset), 'hour') : localDay(startedAt, tzOffset);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

/** The buckets of the page: the spend of each day or hour from the quarter rows, and the rest from the statement's buckets. */
function bucketsOf(
  spend: Spend,
  period: PeriodFigures,
  stalls: Map<string, number>,
  unit: BucketUnit,
): StatsPage['buckets'] {
  const byKey = new Map(period.buckets.map((bucket) => [bucket.key, bucket]));
  const keys = spend.map(({ key }) => labelOf(key, unit));
  return {
    keys,
    spent: spend.map(({ usd }) => usd),
    tasks: keys.map((key) => byKey.get(key)?.tasksDone ?? 0),
    epics: keys.map((key) => byKey.get(key)?.epicsDone ?? 0),
    taskCost: keys.map((key) => byKey.get(key)?.taskMedianUsd ?? null),
    taskTime: keys.map((key) => byKey.get(key)?.taskMedianMs ?? null),
    firstTry: keys.map((key) => byKey.get(key)?.firstTryShare ?? null),
    stalls: keys.map((key) => stalls.get(key) ?? 0),
  };
}

/** The bucket with the most spend; null when no bucket has any. */
function busiestOf(buckets: StatsPage['buckets']): StatsPage['busiest'] {
  return buckets.keys.reduce<StatsPage['busiest']>(
    (busiest, key, index) =>
      buckets.spent[index] > (busiest?.usd ?? 0) ? { key, usd: buckets.spent[index] } : busiest,
    null,
  );
}

/** The seven figures, each with the same figure of the period before when it is compared. */
function figuresOf(now: Totals, before: Totals | null): StatsPage['figures'] {
  const pair = (of: (totals: Totals) => number | null) => ({ value: of(now), previous: before ? of(before) : null });
  return {
    spent: pair((totals) => totals.spent),
    tasks: pair((totals) => totals.figures.tasks.finished),
    epics: pair((totals) => totals.figures.epics.finished),
    'task-cost': pair((totals) => totals.figures.tasks.medianUsd),
    'task-time': pair((totals) => totals.figures.tasks.medianMs),
    'first-try': pair((totals) => shareOf(totals.figures.tasks.firstTry, totals.figures.tasks.finished)),
    stalls: pair((totals) => totals.stalls),
  };
}

/** A unit's figures as the page shows them: its first-try count turned into its share. */
function unitOf(unit: Unit): StatsPage['tasks'] {
  return { ...unit, firstTry: shareOf(unit.firstTry, unit.finished) };
}

/** The title a person sees for a run the page names, from its stored title or its requirements. */
function titleOf(run: Named, requirements: Map<number, string>): string {
  return viewTitle({ key: run.key, title: run.title, briefHead: run.prompt ?? null }, requirements.get(run.id) ?? null);
}

/**
 * The Stats page: one period, read from the held statement of the period (and of the period before, when compared), from
 * the kept quarter rows for the spend and the money, from the stall rows and from the run list's first ten rows. Each
 * query is sent once per answer, and the names of the checks only when there are check returns.
 */
@Injectable()
export class StatsPageReport {
  private readonly logger = new Logger(StatsPageReport.name);

  constructor(
    private readonly figures: FigureReads,
    private readonly pages: StatsPageRepository,
    private readonly stats: StatsRepository,
    private readonly names: CheckNames,
    private readonly clock: Clock,
  ) {}

  /** The page of a range for a viewer `tz` minutes behind UTC; `hold` reads the periods and the check names, held or direct. */
  async report(query: { range: StatsRangeWord; tz: number }, hold: StatsHold = READ_DIRECTLY): Promise<StatsPage> {
    const { range, tz } = query;
    const phases = new PhaseTimes(this.clock);
    const now = this.clock.now();
    const windows = periodWindows(range, tz, now);
    const { current: window } = windows;
    const { firstRunAt, plannerAt } = await this.figures.firstTimes();
    const compared = comparedOf(windows, earliestOf([firstRunAt, plannerAt]));
    const stalls = await phases.time('stalls', () =>
      this.stats.stallsSince(windows.from === null ? null : window.fromUtc),
    );
    const from =
      windows.from ??
      localDay(earliestOf([firstRunAt, plannerAt, ...stalls.map(({ startedAt }) => startedAt)]) ?? now, tz);
    const period = await phases.time('period', () =>
      hold.period('current', window, () => this.pages.periodFigures(window)),
    );
    const quarters = await phases.time('quarters', () =>
      this.figures.quarters({ from: windows.from ?? undefined, tzOffset: tz, unit: window.unit }),
    );
    const previousWindow = compared ? windows.previous : null;
    const before =
      previousWindow &&
      (await phases.time('previous', () =>
        hold.period('previous', previousWindow, () => this.pages.periodFigures(previousWindow, true)),
      ));
    const beforeTotals = before && totalsOf(before);
    const spend = keptBucketsOf(quarters, { from, to: windows.to, unit: window.unit });
    const spent = totalOf(spend).usd;
    const buckets = bucketsOf(spend, period, stallCountsOf(stalls, tz, window.unit), window.unit);
    const checks = await phases.time('checks', () => this.names.rename(checkCommandsOf(quarters), hold.names));
    const listed = await phases.time('runs', () =>
      this.pages.runRows(runRowsInputOf({ range, tz, sort: 'cost', order: 'desc', all: false }, now)),
    );
    const dearest = period.dearestEpic ?? period.dearestRun;
    const requirements = await phases.time('documents', () =>
      this.requirementsOf([...listed.rows, ...(dearest ? [dearest] : [])]),
    );
    const page: StatsPage = {
      range,
      from,
      to: windows.to,
      unit: window.unit,
      compared,
      figures: figuresOf(
        { spent, stalls: stalls.length, figures: period },
        before && beforeTotals && { spent: beforeTotals.usd, stalls: beforeTotals.stalls, figures: before },
      ),
      buckets,
      tasks: unitOf(period.tasks),
      epics: unitOf(period.epics),
      runs: {
        total: period.runs.total,
        done: period.runs.done,
        active: period.runs.active,
        failed: period.runs.failed,
        merged: period.runs.merged,
        doneUsd: period.runs.done > 0 ? spent / period.runs.done : null,
        medianMs: period.runs.medianMs,
        agentMs: sumOf(quarters, (row: QuarterRow) => row.agentMsOfAgents),
        limits: sumOf(quarters, limited),
      },
      money: moneyBreakdown(quarters),
      back: backOf(quarters, checks),
      cameBack: period.cameBack,
      busiest: busiestOf(buckets),
      dearest: dearest && {
        kind: period.dearestEpic ? 'epic' : 'run',
        key: dearest.key,
        title: titleOf(dearest, requirements),
        usd: dearest.usd,
        tasks: dearest.tasks,
        ms: dearest.ms,
        returns: dearest.returns,
      },
      rows: statsRowsOf(listed, requirements),
    };
    if (phases.took() > SLOW_MS) {
      this.logger.warn(`GET /stats took ${phases.took()} ms: ${phases.line()}`);
    }
    return page;
  }

  /** The run rows of a query: the sort and order asked, the first ten or all, and a picked bucket; titled as the run list titles them. */
  async rows(query: StatsRowsQuery): Promise<StatsRows> {
    const found = await this.pages.runRows(runRowsInputOf(query, this.clock.now()));
    return statsRowsOf(found, await this.requirementsOf(found.rows));
  }

  /** The requirements of the runs whose titles are not stored, in one read; none is sent when every title is stored. */
  private async requirementsOf(runs: Named[]): Promise<Map<number, string>> {
    const ids = untitledRunIds(runs);
    return ids.length > 0 ? this.stats.requirementsOf(ids) : new Map();
  }
}
