import { Injectable, Logger } from '@nestjs/common';
import { Clock } from '../../../core/clock';
import { isHostOutage } from '../../../core/errors/swarmloop-error';
import type { CodeHost, PipelineSnapshot } from '../../../integrations/code-host/code-host';
import { RERUN_PAUSES_MS } from './rerun-pauses';

/** A main whose CI did not run the project's own steps: what the reading of its head is. */
interface OutageMain {
  repository: string;
  project: string;
  head: string;
  snapshot: PipelineSnapshot;
}

/** What one reading of an outage main comes to: a wait with its note, or a red main with what was tried. */
export interface OutageReading {
  state: 'pending' | 'red';
  note: string;
}

/** The re-runs of one head of a repository. A new head starts over. */
interface HeadReruns {
  head: string;
  done: number;
  /** When each failure (by its key) was first seen, as a time in ms. */
  firstSeen: Map<string, number>;
  /** The keys whose re-run was started. */
  taken: Set<string>;
  /** Why the host refused a re-run; the re-runs end with it. */
  refusal: string | null;
}

const SHORT_HEAD = 7;

function failedRuns(snapshot: PipelineSnapshot): PipelineSnapshot['runs'] {
  return snapshot.runs.filter((run) => run.status === 'failed' || run.status === 'canceled');
}

/**
 * Re-runs the failed jobs of a main whose CI did not run the project's own steps (the code host or the network could
 * not be reached), on the same commit and after the pauses of a run's CI step. Until the last re-run ends the same way
 * the main waits with the time of its next try; then it is red, with what was tried.
 */
@Injectable()
export class MainReruns {
  constructor(private readonly clock: Clock) {}

  private readonly logger = new Logger(MainReruns.name);
  private readonly heads = new Map<string, HeadReruns>();

  /** Reads an outage main: re-runs its failed jobs when their pause is over, once for each failure of a head. */
  async read(host: Pick<CodeHost, 'rerunFailedJobs'>, main: OutageMain): Promise<OutageReading> {
    const reruns = this.headOf(main);
    const runs = failedRuns(main.snapshot);
    const ids = runs.flatMap((run) => run.jobs.map((job) => job.id)).sort((a, b) => a - b);
    const key = `main-rerun:${main.repository}:${main.head}:${ids.join(',')}`;
    const pause = RERUN_PAUSES_MS[reruns.done];
    if (reruns.refusal !== null || runs.length === 0) {
      return this.spent(main, reruns);
    }
    if (reruns.taken.has(key)) {
      return {
        state: 'pending',
        note: `${this.what(main)}; re-run ${reruns.taken.size} of ${RERUN_PAUSES_MS.length} is running`,
      };
    }
    if (pause === undefined) {
      return this.spent(main, reruns);
    }
    const first = reruns.firstSeen.get(key) ?? this.clock.now();
    reruns.firstSeen.set(key, first);
    if (this.clock.now() < first + pause) {
      const at = new Date(first + pause).toISOString();
      return {
        state: 'pending',
        note: `${this.what(main)}; re-run ${reruns.done + 1} of ${RERUN_PAUSES_MS.length} at ${at}`,
      };
    }
    reruns.taken.add(key);
    try {
      for (const run of runs) {
        await host.rerunFailedJobs(main.project, run.id);
      }
    } catch (error) {
      if (isHostOutage(error)) {
        reruns.taken.delete(key);
        throw error;
      }
      reruns.refusal = error instanceof Error ? error.message : 're-run failed';
      return this.spent(main, reruns);
    }
    reruns.done += 1;
    this.logger.log(
      `re-ran the failed jobs of ${main.repository} on ${main.head} (${reruns.done} of ${RERUN_PAUSES_MS.length})`,
    );
    return { state: 'pending', note: `${this.what(main)}; re-run ${reruns.done} of ${RERUN_PAUSES_MS.length} started` };
  }

  private headOf(main: OutageMain): HeadReruns {
    const kept = this.heads.get(main.repository);
    if (kept?.head === main.head) return kept;
    const fresh: HeadReruns = { head: main.head, done: 0, firstSeen: new Map(), taken: new Set(), refusal: null };
    this.heads.set(main.repository, fresh);
    return fresh;
  }

  private what(main: OutageMain): string {
    return `the CI of ${main.head.slice(0, SHORT_HEAD)} did not run the project's own steps (the code host or the network could not be reached)`;
  }

  /** The reading of a main whose re-runs ended: red, with what was tried. */
  private spent(main: OutageMain, reruns: HeadReruns): OutageReading {
    const tried = `${reruns.done} of ${RERUN_PAUSES_MS.length} re-runs were tried and each ended the same way`;
    const refused = reruns.refusal === null ? '' : `; the code host refused a re-run: ${reruns.refusal}`;
    return { state: 'red', note: `${this.what(main)}; ${tried}${refused}` };
  }
}
