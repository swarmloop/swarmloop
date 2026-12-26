import { Injectable, Optional } from '@nestjs/common';
import type { ChecksView } from '../../../contract/views/stats';
import { viewPartOf } from '../../../contract/views/live-parts';
import { Clock } from '../../../core/clock';
import { ChecksPeriodReads } from '../../../history/checks-figures/period-reads';
import { LiveWatches } from '../../../live/watch-registry';
import { endsRun } from '../push';
import { daysOf } from './days';
import { checksOf, ciJobsOf, timeOf, WEEK_MS } from './periods';
import { tuningsOf } from './tunings';

/** What a Checks and CI watch asks for: a backlog by name and the viewer's time zone offset. */
interface ChecksQuery {
  backlog: string;
  tz: number;
}

/**
 * The Checks and CI page of a backlog as a watched `checks` read. It is worked out from kept rows in a fixed number of
 * queries, and again only when a change finishes a run: a spend, a visit or any other change reads nothing.
 */
@Injectable()
export class ChecksWatch {
  constructor(
    private readonly clock: Clock,
    private readonly reads: ChecksPeriodReads,
    @Optional() watches?: LiveWatches,
  ) {
    watches?.define('checks', {
      first: async (query) => {
        const view = await this.read(query as ChecksQuery);
        return { part: { view }, state: view };
      },
      next: async (query, _login, state) => {
        const view = await this.read(query as ChecksQuery);
        const part = viewPartOf(state as ChecksView, view);
        return part && { part, state: view };
      },
      heeds: (changes) => changes.some(endsRun),
    });
  }

  /** The page of the backlog as of now. */
  async read({ backlog, tz }: ChecksQuery): Promise<ChecksView> {
    const now = this.clock.now();
    const rows = await this.reads.read(backlog, new Date(now - WEEK_MS).toISOString());
    return {
      time: timeOf(rows.runs, now),
      days: daysOf(rows.runs, now, tz),
      tunings: tuningsOf(rows),
      olderTunings: rows.olderTunings,
      checks: checksOf(rows.runs, rows.checks, now),
      ciJobs: ciJobsOf(rows.runs, rows.jobs, now),
    };
  }
}
