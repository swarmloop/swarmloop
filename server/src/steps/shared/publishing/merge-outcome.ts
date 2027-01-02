import { Injectable, Logger } from '@nestjs/common';
import type { MergeOutcome, MergedFact } from '../../../contract/states/run-state';
import type { DocumentEntity, RunEntity } from '../../../history/entities';
import { DocumentRepository } from '../../../history/documents/document.repository';
import { RunRepository } from '../../../history/runs/run.repository';
import type { ReleaseChange } from '../../../history/runs/run-release';
import { reviewKinds, storedReview } from '../../../agent-result/stored-review';
import { ARTIFACTS } from '../../contract/artifacts';
import { deliveryOf, parsedDelivery, stillPublishing } from '../../contract/delivery-list';
import { MergeRequestLookup } from '../../merge-request/lookup';
import { requirementsFact } from '../requirement-reads/requirements-fact';

/** The requirements a run met and all of them. */
type RequirementsFact = { met: number; total: number };

/** What the write of a run's outcome sets: its time, and the outcome or the note. */
export type OutcomeRelease = { doneAt: string; merge?: MergeOutcome; reason?: { code: string; message: string } };

/** What the outcome of a run is read from: its merge requests, its delivery list and the repositories that are read only. */
export interface OutcomeFacts {
  /** The merge requests the run opened, by host project; null when it has none. */
  records: { project: string; iid: number; url: string }[] | null;
  /** The body of the run's delivery list, or null when it has none. */
  delivery: string | null;
  readOnly: readonly string[];
}

/** The commit page beside a request's page: `…/pull/7` and `…/-/merge_requests/7` have `…/commit/<sha>` and `…/-/commit/<sha>`. */
function commitUrl(requestUrl: string, sha: string | null): string | null {
  const match = /^(.+?)(\/-)?\/(?:pull|merge_requests)\/\d+\/?$/.exec(requestUrl);
  return sha && match ? `${match[1]}${match[2] ?? ''}/commit/${sha}` : null;
}

export const REQUIREMENT_KINDS = [ARTIFACTS.requirementList.kind, ...reviewKinds('requirements')];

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

/**
 * The one writer of a merged run's outcome: the merge queues and the merge watch all write it here. It is written
 * only while the run has none, so of two writers the later one changes nothing and tells nobody.
 */
@Injectable()
export class MergeOutcomeRecord {
  private readonly logger = new Logger(MergeOutcomeRecord.name);

  constructor(
    private readonly runs: RunRepository,
    private readonly documents: DocumentRepository,
    private readonly lookup: MergeRequestLookup,
  ) {}

  /** True while the run settles nothing: it has no request yet, or a repository still has work and no request. */
  waits(facts: OutcomeFacts): boolean {
    return !facts.records || stillPublishing(deliveryOf(parsedDelivery(facts.delivery), [])).length > 0;
  }

  /**
   * Asks the host how each request of a repository the run writes ended. Null while a request is open. A request
   * closed unmerged settles the run at once, unless `settleAtOnce` is off. A request in a read-only repository stays
   * open and is not asked: its record is matched to its repository by the project the delivery list gives it.
   */
  async read(run: RunEntity, facts: OutcomeFacts, settleAtOnce = true): Promise<MergeOutcome | null> {
    if (!run.codeHost) throw new Error('the run has no code host');
    const readOnlyProjects = new Set(
      (parsedDelivery(facts.delivery) ?? [])
        .filter((entry) => entry.project !== undefined && facts.readOnly.includes(entry.repo))
        .map((entry) => entry.project),
    );
    const merged: Record<string, MergedFact> = {};
    let closed: MergeOutcome | null = null;
    let open = false;
    for (const { project, iid, url } of (facts.records ?? []).filter((found) => !readOnlyProjects.has(found.project))) {
      const state = await this.lookup.state(run, project, iid);
      if (state.state === 'closed') {
        closed ??= { closed: { repo: project, by: state.by, at: state.at } };
        if (settleAtOnce) return closed;
      } else if (state.state === 'open') open = true;
      else merged[project] = { sha: state.sha, by: state.by, at: state.at, url: commitUrl(url, state.sha) };
    }
    return open ? null : (closed ?? { merged });
  }

  /**
   * Writes the release as the run's state, with the requirements of a merged outcome, while the run has no outcome.
   * `stored` are the requirement documents of the run when the caller read them for many runs at once. False when the
   * run had an outcome already.
   */
  async write(run: RunEntity, release: OutcomeRelease, stored?: DocumentEntity[]): Promise<boolean> {
    const requirements =
      release.merge && 'merged' in release.merge
        ? (requirementsOfDocuments(stored ?? (await this.documents.documentsOfKinds(run.id, REQUIREMENT_KINDS))) ??
          undefined)
        : undefined;
    const change: ReleaseChange = { status: 'done', ...release, requirements };
    return this.runs.releaseUnmerged(run, change);
  }

  /**
   * A merge queue's record of a run whose requests it has merged: the outcome the host reports, written before the
   * task or part is saved as merged. A host that does not answer, a write that fails or a request not yet merged
   * writes nothing and fails nothing: the merge watch writes the run later.
   */
  async record(run: RunEntity, loadFacts: () => Promise<OutcomeFacts>): Promise<void> {
    try {
      const fresh = await this.runs.findById(run.id);
      if (fresh?.status !== 'done' || fresh.mergeOutcome) return;
      const facts = await loadFacts();
      if (this.waits(facts)) return;
      const merge = await this.read(fresh, facts, false);
      if (merge && 'merged' in merge) await this.write(fresh, { doneAt: fresh.doneAt ?? fresh.updatedAt, merge });
    } catch (error) {
      this.logger.warn(
        `The merge of ${run.key} was not recorded on its run: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
