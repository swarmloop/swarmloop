import { BadRequestException, Controller, Get, Logger, Query } from '@nestjs/common';
import type { StatsView } from '../../contract/api';
import { reviewKinds } from '../../agent-result/stored-review';
import { Clock } from '../../core/clock';
import { PhaseTimes, SLOW_MS } from '../../core/output/phase-times';
import { RunRepository } from '../../history/runs/run.repository';
import { documentsFor, type WantedDocuments } from '../../history/stats/documents';
import { StatsRepository, type StatsRunRow } from '../../history/stats/stats.repository';
import { ARTIFACTS } from '../../steps/contract/artifacts';
import { untitledRunIds } from '../run-view/run-title';
import { buildStats, MAX_TZ_OFFSET, rangeStart, type StatsRange } from './stats';
import { countedRunsOf, endedBy } from './units';

const MAX_DAYS = 3650;

/** The documents the report counts besides the plan chats: the requirements of untitled runs and what the merged runs' requirements need. */
function wantedDocuments(runs: StatsRunRow[]): { titles: WantedDocuments; merged: WantedDocuments } {
  const merged = countedRunsOf(runs).filter(({ run }) => endedBy(run) === 'merged');
  return {
    titles: { runIds: untitledRunIds(runs), kinds: ['requirements'] },
    merged: {
      runIds: merged.map(({ run }) => run.id),
      kinds: [ARTIFACTS.requirementList.kind, ...reviewKinds('requirements')],
    },
  };
}

export function integer(value: string | undefined, fallback: number, min: number, max: number, name: string): number {
  if (value === undefined || value === '') {
    return fallback;
  }
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new BadRequestException(`${name} must be a whole number from ${min} to ${max}`);
  }
  return parsed;
}

@Controller('stats')
export class StatsController {
  private readonly logger = new Logger(StatsController.name);

  constructor(
    private readonly stats: StatsRepository,
    private readonly runs: RunRepository,
    private readonly clock: Clock,
  ) {}

  /** `days`: the last N local days, 0 for every run (default 30). `tz`: the viewer's `getTimezoneOffset()`. */
  @Get()
  async report(@Query('days') days?: string, @Query('tz') tz?: string): Promise<StatsView> {
    const range: StatsRange = {
      days: integer(days, 30, 0, MAX_DAYS, 'days'),
      tzOffset: integer(tz, 0, -MAX_TZ_OFFSET, MAX_TZ_OFFSET, 'tz'),
    };
    const phases = new PhaseTimes(this.clock);
    const now = this.clock.now();
    let wantedMs = 0;
    const rows = await this.stats.read(
      rangeStart(now, range),
      (runs) => {
        const began = this.clock.now();
        try {
          return Object.values(wantedDocuments(runs));
        } finally {
          wantedMs += this.clock.now() - began;
        }
      },
      phases,
    );
    const afterRead = this.clock.now();
    const { titles, merged } = wantedDocuments(rows.runs);
    const requirements = new Map(documentsFor(rows.documents, titles).map(({ runId, body }) => [runId, body]));
    const mergedDocuments = documentsFor(rows.documents, merged);
    phases.add('wanted documents', wantedMs + this.clock.now() - afterRead);
    // Only the runs in the range are summed, and their step rows are the ones already read.
    const durations = await phases.time('durations', () =>
      this.runs.durationByRun(range.days > 0 ? rows.runs.map((run) => run.id) : undefined, rows.durationRows),
    );
    const view = await phases.time('build', () =>
      Promise.resolve(buildStats(rows, durations, now, range, requirements, mergedDocuments)),
    );
    if (phases.took() > SLOW_MS) {
      this.logger.warn(`GET /stats took ${phases.took()} ms: ${phases.line()}`);
    }
    return view;
  }
}
