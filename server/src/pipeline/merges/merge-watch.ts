import { Injectable, Logger } from '@nestjs/common';
import { IsNull, Not } from 'typeorm';
import type { MergeOutcome, MergedFact } from '../../contract/states/run-state';
import { REASON } from '../../contract/states/run-state';
import { isPlanned } from '../../contract/states/planned';
import { Clock } from '../../core/clock';
import { isHostOutage } from '../../core/errors/swarmloop-error';
import type { DocumentEntity, RunEntity } from '../../history/entities';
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
import { parsedDelivery } from './run-delivery';
import { RepositoryAccess } from '../../steps/shared/git-work/repository-access';

const DAY_MS = 86_400_000;
/** How long a done run waits for its merge request to be merged or closed. */
const WAIT_DAYS = 30;

/** The requirements a run met and all of them. */
type RequirementsFact = { met: number; total: number };

/** The bodies one pass reads for all its runs at once, by run key. */
interface PassBodies {
  /** The latest merge request record of each run that has one. */
  requests: ReadonlyMap<string, string>;
  /** The latest delivery list of each run that has a merge request record. */
  deliveries: ReadonlyMap<string, string>;
  /** The read-only repository names of each run, by run id. */
  readOnly: ReadonlyMap<number, string[]>;
}

/** What the pass found for one run to write: the release the run gets, and the history line of a run that was not done. */
interface Settlement {
  run: RunEntity;
  release: { doneAt: string; merge?: MergeOutcome; reason?: { code: string; message: string } };
  line?: string;
}

/** What looking at one run gave: a write for it, and whether the code host did not answer. */
interface Watched {
  settlement: Settlement | null;
  hostDown: boolean;
}

const NOTHING: Watched = { settlement: null, hostDown: false };

/** The commit page beside a request's page: `…/pull/7` and `…/-/merge_requests/7` have `…/commit/<sha>` and `…/-/commit/<sha>`. */
function commitUrl(requestUrl: string, sha: string | null): string | null {
  const match = /^(.+?)(\/-)?\/(?:pull|merge_requests)\/\d+\/?$/.exec(requestUrl);
  return sha && match ? `${match[1]}${match[2] ?? ''}/commit/${sha}` : null;
}

const REQUIREMENT_KINDS = [ARTIFACTS.requirementList.kind, ...reviewKinds('requirements')];

/** The requirements the run's requirements review marks met and all of them in its stored documents, or null when it has no marks. */
function requirementsOfDocuments(stored: DocumentEntity[]): RequirementsFact | null {
  const marks = storedReview('requirements', stored)?.requirements;
  return marks && marks.length > 0 ? requirementsFact(stored, marks) : null;
}

/** The requirements the run's requirements review marks met and all of them, or null when the run has no marks. */
export async function mergeRequirements(
  documents: DocumentRepository,
  runId: number,
): Promise<RequirementsFact | null> {
  return requirementsOfDocuments(await documents.documentsOfKinds(runId, REQUIREMENT_KINDS));
}

/** The newest requirement documents of each of the runs, by run id, in one read. A run with none has no entry. */
async function requirementDocumentsOf(
  documents: DocumentRepository,
  runIds: number[],
): Promise<Map<number, DocumentEntity[]>> {
  const byRun = new Map<number, DocumentEntity[]>();
  for (const document of await documents.latestDocuments(runIds, REQUIREMENT_KINDS)) {
    byRun.set(document.runId, [...(byRun.get(document.runId) ?? []), document]);
  }
  return byRun;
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
    private readonly access: RepositoryAccess,
  ) {}

  /**
   * One pass over the runs that are not working and whose merge requests have not ended. It reads the records of all
   * its runs at once, asks the code host run by run, and then writes what it found. A host that does not answer ends
   * the asking: the next pass tries again.
   */
  async run(): Promise<void> {
    const listed = await this.runs.listRuns({ status: Not('running'), mergeOutcome: IsNull() });
    const watched = listed.filter((run) => {
      // A subtask its epic closed keeps its reason: its closed merge requests do not make it `closed`.
      const { state, reason, outcome } = storedState(run);
      // A planned run has not started: it has no merge request to watch.
      return outcome !== 'skipped' && !isPlanned(state, reason);
    });
    await this.apply(await this.settle(watched, await this.bodiesOf(watched)));
  }

  /** A run that waited more than 30 days is not read again: its note is stored or its watching stopped. */
  private expired(run: RunEntity): boolean {
    const since = run.status === 'done' ? (run.doneAt ?? run.updatedAt) : run.updatedAt;
    return this.clock.now() - Date.parse(since) > WAIT_DAYS * DAY_MS;
  }

  private async bodiesOf(runs: readonly RunEntity[]): Promise<PassBodies> {
    const live = runs.filter((run) => !this.expired(run));
    const keys = live.map((run) => run.key);
    const requests = await this.documents.latestBodyOfRuns(keys, 'merge_request');
    const withRequest = keys.filter((key) => requests.get(key));
    return {
      requests,
      deliveries: await this.documents.latestBodyOfRuns(withRequest, ARTIFACTS.delivery.kind),
      readOnly: await this.access.readOnlyOfRuns(live),
    };
  }

  /**
   * The records of the repositories a run writes. A request in a repository marked read only stays open and is not
   * watched: its record is matched to its repository by the project the delivery list gives it. A run with no list
   * keeps all its records.
   */
  private writtenRecords<T extends { project: string }>(run: RunEntity, records: T[], bodies: PassBodies): T[] {
    const readOnly = bodies.readOnly.get(run.id) ?? [];
    const readOnlyProjects = new Set(
      (parsedDelivery(bodies.deliveries.get(run.key)) ?? [])
        .filter((entry) => entry.project !== undefined && readOnly.includes(entry.repo))
        .map((entry) => entry.project),
    );
    return records.filter((record) => !readOnlyProjects.has(record.project));
  }

  /** Asks the host about each run and gathers what to write. It stops after the run whose host did not answer. */
  private async settle(runs: readonly RunEntity[], bodies: PassBodies): Promise<Settlement[]> {
    const settled: Settlement[] = [];
    for (const run of runs) {
      try {
        const found = await (run.status === 'done' ? this.watch(run, bodies) : this.watchUnfinished(run, bodies));
        if (found.settlement) settled.push(found.settlement);
        if (found.hostDown) break;
      } catch (error) {
        this.logger.warn(`merge watch of ${run.key} failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return settled;
  }

  /**
   * Writes what the pass found, in the order of the runs. The documents of every merged run are read once, and each
   * run's requirements are worked out in its own try, so a run whose review cannot be read does not stop the others.
   */
  private async apply(settled: readonly Settlement[]): Promise<void> {
    const isMerged = ({ release }: Settlement): boolean => release.merge !== undefined && 'merged' in release.merge;
    const stored = await requirementDocumentsOf(
      this.documents,
      settled.filter(isMerged).map(({ run }) => run.id),
    );
    for (const found of settled) {
      const { run, release, line } = found;
      try {
        const requirements = isMerged(found)
          ? (requirementsOfDocuments(stored.get(run.id) ?? []) ?? undefined)
          : undefined;
        const released = await this.runs.release(run, { status: 'done', ...release, requirements });
        if (line !== undefined && released.status === 'done') {
          await this.events.recordLoop(run, MERGE_WATCH_COUNTER, 0, line);
        }
      } catch (error) {
        this.logger.warn(`merge watch of ${run.key} failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }

  /** `doneAt` is stored the first time the run is seen: a done run is rarely written again, so its `updatedAt` is close to it. */
  private async watch(run: RunEntity, bodies: PassBodies): Promise<Watched> {
    const doneAt = run.doneAt ?? run.updatedAt;
    if (this.expired(run)) {
      return {
        settlement: this.note(run, doneAt, {
          code: REASON.mergeWatchStopped,
          message: `The merge request was not merged or closed in ${WAIT_DAYS} days: swarmloop stopped watching it.`,
        }),
        hostDown: false,
      };
    }
    const body = bodies.requests.get(run.key);
    if (!body || this.stillPublishing(run, bodies)) return NOTHING;
    let merge: MergeOutcome | null;
    try {
      merge = await this.read(run, this.writtenRecords(run, parseMergeRequests(body), bodies));
    } catch (error) {
      return {
        settlement: this.note(run, doneAt, {
          code: REASON.mergeWatchUnavailable,
          message: `The code host cannot be read, so the merge request is not watched: ${error instanceof Error ? error.message : String(error)}`,
        }),
        hostDown: isHostOutage(error),
      };
    }
    if (merge) return { settlement: { run, release: { doneAt, merge } }, hostDown: false };
    return run.doneAt !== doneAt || run.stateReason
      ? { settlement: { run, release: { doneAt } }, hostDown: false }
      : NOTHING;
  }

  /**
   * A run that is not done is left as it is, and changes only when every request has ended: the outcome is written
   * with the run's state and the history line. A host that cannot be read, or a run not touched for 30 days, writes nothing.
   */
  private async watchUnfinished(run: RunEntity, bodies: PassBodies): Promise<Watched> {
    if (this.expired(run)) return NOTHING;
    const body = bodies.requests.get(run.key);
    if (!body || this.stillPublishing(run, bodies)) return NOTHING;
    let merge: MergeOutcome | null;
    try {
      merge = await this.read(run, this.writtenRecords(run, parseMergeRequests(body), bodies), false);
    } catch (error) {
      return { settlement: null, hostDown: isHostOutage(error) };
    }
    if (!merge) return NOTHING;
    const line = this.endedLine(run, merge);
    return { settlement: { run, release: { doneAt: this.clock.iso(), merge }, line }, hostDown: false };
  }

  /** The history line of a run that ended while it was not done; a run whose requests are all read only merged nothing. */
  private endedLine(run: RunEntity, merge: MergeOutcome): string {
    const state = `while the run was ${run.state}; the run is done.`;
    if ('closed' in merge) return `The merge request was closed on ${this.lookup.label(run.codeHost)} ${state}`;
    if (Object.keys(merge.merged).length === 0) {
      return `Its merge requests are in read-only repositories, so nothing was merged ${state}`;
    }
    return `The merge request was merged on ${this.lookup.label(run.codeHost)} ${state}`;
  }

  /** A repository with work that has no request yet: the run delivers nothing complete, so no outcome can be settled. */
  private stillPublishing(run: RunEntity, bodies: PassBodies): boolean {
    return stillPublishing(deliveryOf(parsedDelivery(bodies.deliveries.get(run.key)), [])).length > 0;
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

  /** The note to store once: a pass that finds the same note stored writes nothing. */
  private note(run: RunEntity, doneAt: string, reason: { code: string; message: string }): Settlement | null {
    if (run.doneAt === doneAt && storedState(run).reason?.code === reason.code) return null;
    return { run, release: { doneAt, reason } };
  }
}
