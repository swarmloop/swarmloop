import { Injectable, Logger } from '@nestjs/common';
import { IsNull, Not } from 'typeorm';
import type { MergeOutcome, MergedFact } from '../../contract/states/run-state';
import { REASON } from '../../contract/states/run-state';
import { isPlanned } from '../../contract/states/planned';
import { Clock } from '../../core/clock';
import { isHostOutage } from '../../core/errors/swarmloop-error';
import type { RunEntity } from '../../history/entities';
import { DocumentRepository } from '../../history/documents/document.repository';
import { EventRepository } from '../../history/documents/event.repository';
import { MERGE_WATCH_COUNTER } from '../../history/visits/loop-detail';
import { RunRepository } from '../../history/runs/run.repository';
import { storedState } from '../../history/run-state';
import { reviewKinds, storedReview } from '../../agent-result/stored-review';
import { ARTIFACTS } from '../../steps/contract/artifacts';
import { MergeRequestLookup } from '../../steps/merge-request/lookup';
import { requirementsFact } from '../../steps/shared/requirement-reads/requirements-fact';
import { parseMergeRequests } from '../../steps/merge-request/record';
import { deliveryOf, stillPublishing } from '../../steps/contract/delivery-list';
import { storedDelivery } from './run-delivery';

const DAY_MS = 86_400_000;
/** How long a done run waits for its merge request to be merged or closed. */
const WAIT_DAYS = 30;

/** The commit page beside a request's page: `…/pull/7` and `…/-/merge_requests/7` have `…/commit/<sha>` and `…/-/commit/<sha>`. */
function commitUrl(requestUrl: string, sha: string | null): string | null {
  const match = /^(.+?)(\/-)?\/(?:pull|merge_requests)\/\d+\/?$/.exec(requestUrl);
  return sha && match ? `${match[1]}${match[2] ?? ''}/commit/${sha}` : null;
}

/** The requirements the run's requirements review marks met and all of them, or null when the run has no marks. */
export async function mergeRequirements(
  documents: DocumentRepository,
  runId: number,
): Promise<{ met: number; total: number } | null> {
  const kinds = [ARTIFACTS.requirementList.kind, ...reviewKinds('requirements')];
  const stored = await documents.documentsOfKinds(runId, kinds);
  const marks = storedReview('requirements', stored)?.requirements;
  return marks && marks.length > 0 ? requirementsFact(stored, marks) : null;
}

/**
 * Asks the code host, read-only, how the merge requests of the runs that are not working ended. A run whose requests
 * are all merged becomes `merged`; one with a request closed unmerged becomes `closed`. Whoever merged it counts. A
 * done run on a host that cannot be read stays done with a note, and the next pass tries again. A run that is stopped,
 * blocked, failed or waiting is left as it is until all its requests have ended, and then becomes done.
 */
@Injectable()
export class MergeWatch {
  private readonly logger = new Logger(MergeWatch.name);

  constructor(
    private readonly runs: RunRepository,
    private readonly documents: DocumentRepository,
    private readonly events: EventRepository,
    private readonly lookup: MergeRequestLookup,
    private readonly clock: Clock,
  ) {}

  /** One pass over the runs that are not working and whose merge requests have not ended. A host that does not answer ends the pass: the next one tries again. */
  async run(): Promise<void> {
    for (const run of await this.runs.listRuns({ status: Not('running'), mergeOutcome: IsNull() })) {
      // A subtask its epic closed keeps its reason: its closed merge requests do not make it `closed`.
      const { state, reason, outcome } = storedState(run);
      if (outcome === 'skipped') continue;
      // A planned run has not started: it has no merge request to watch.
      if (isPlanned(state, reason)) continue;
      try {
        const hostDown = await (run.status === 'done' ? this.watch(run) : this.watchUnfinished(run));
        if (hostDown) return;
      } catch (error) {
        this.logger.warn(`merge watch of ${run.key} failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }

  /** `doneAt` is stored the first time the run is seen: a done run is rarely written again, so its `updatedAt` is close to it. */
  private async watch(run: RunEntity): Promise<boolean> {
    const doneAt = run.doneAt ?? run.updatedAt;
    if (this.clock.now() - Date.parse(doneAt) > WAIT_DAYS * DAY_MS) {
      await this.note(run, doneAt, {
        code: REASON.mergeWatchStopped,
        message: `The merge request was not merged or closed in ${WAIT_DAYS} days: swarmloop stopped watching it.`,
      });
      return false;
    }
    const body = await this.documents.latestBody(run.key, 'merge_request');
    if (!body || (await this.stillPublishing(run))) return false;
    let merge: MergeOutcome | null;
    try {
      merge = await this.read(run, parseMergeRequests(body));
    } catch (error) {
      await this.note(run, doneAt, {
        code: REASON.mergeWatchUnavailable,
        message: `The code host cannot be read, so the merge request is not watched: ${error instanceof Error ? error.message : String(error)}`,
      });
      return isHostOutage(error);
    }
    if (merge) {
      await this.runs.release(run, {
        status: 'done',
        doneAt,
        merge,
        requirements: await this.requirementsOf(run, merge),
      });
    } else if (run.doneAt !== doneAt || run.stateReason) {
      await this.runs.release(run, { status: 'done', doneAt });
    }
    return false;
  }

  /**
   * A run that is not done is left as it is, and changes only when every request has ended: the outcome is written
   * with the run's state and the history line. A host that cannot be read, or a run not touched for 30 days, writes nothing.
   * True when the host did not answer.
   */
  private async watchUnfinished(run: RunEntity): Promise<boolean> {
    if (this.clock.now() - Date.parse(run.updatedAt) > WAIT_DAYS * DAY_MS) return false;
    const body = await this.documents.latestBody(run.key, 'merge_request');
    if (!body || (await this.stillPublishing(run))) return false;
    let merge: MergeOutcome | null;
    try {
      merge = await this.read(run, parseMergeRequests(body), false);
    } catch (error) {
      return isHostOutage(error);
    }
    if (!merge) return false;
    const before = run.state;
    const requirements = await this.requirementsOf(run, merge);
    const released = await this.runs.release(run, { status: 'done', doneAt: this.clock.iso(), merge, requirements });
    if (released.status !== 'done') return false;
    const ended = 'merged' in merge ? 'merged' : 'closed';
    const host = this.lookup.label(run.codeHost);
    await this.events.recordLoop(
      run,
      MERGE_WATCH_COUNTER,
      0,
      `The merge request was ${ended} on ${host} while the run was ${before}; the run is done.`,
    );
    return false;
  }

  /** The requirements the run met, to be stored in the write that makes it merged; none for a closed run. */
  private async requirementsOf(
    run: RunEntity,
    merge: MergeOutcome,
  ): Promise<{ met: number; total: number } | undefined> {
    return 'merged' in merge ? ((await mergeRequirements(this.documents, run.id)) ?? undefined) : undefined;
  }

  /** A repository with work that has no request yet: the run delivers nothing complete, so no outcome can be settled. */
  private async stillPublishing(run: RunEntity): Promise<boolean> {
    return stillPublishing(deliveryOf(await storedDelivery(this.documents, run.key), [])).length > 0;
  }

  /** Null while a request is open. A request closed unmerged settles the run at once, unless `settleAtOnce` is off. */
  private async read(
    run: RunEntity,
    records: { project: string; iid: number; url: string }[],
    settleAtOnce = true,
  ): Promise<MergeOutcome | null> {
    if (!run.codeHost) throw new Error('the run has no code host');
    const merged: Record<string, MergedFact> = {};
    let closed: MergeOutcome | null = null;
    let open = false;
    for (const { project, iid, url } of records) {
      const state = await this.lookup.state(run, project, iid);
      if (state.state === 'closed') {
        closed ??= { closed: { repo: project, by: state.by, at: state.at } };
        if (settleAtOnce) return closed;
      } else if (state.state === 'open') open = true;
      else merged[project] = { sha: state.sha, by: state.by, at: state.at, url: commitUrl(url, state.sha) };
    }
    return open ? null : (closed ?? { merged });
  }

  /** Stores the note once: a pass that finds the same note writes nothing. */
  private async note(run: RunEntity, doneAt: string, reason: { code: string; message: string }): Promise<void> {
    if (run.doneAt === doneAt && storedState(run).reason?.code === reason.code) return;
    await this.runs.release(run, { status: 'done', doneAt, reason });
  }
}
