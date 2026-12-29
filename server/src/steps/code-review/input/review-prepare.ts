import { realpathSync } from 'fs';
import type { AppConfig } from '../../../config/env/env';
import type { DocumentRepository } from '../../../history/documents/document.repository';
import type { FlowRepository } from '../../../history/documents/flow.repository';
import { root } from '../../../history/files/run-paths';
import { assertInsideWork, workRoots } from '../../../sandbox/mounts/allowed-path';
import { SwarmloopError } from '../../../core/errors/swarmloop-error';
import type { StepContext } from '../../step-core';
import type { CheckoutService } from '../../shared/git-work/checkout.service';
import { writtenMounts, type RepositoryAccess } from '../../shared/git-work/repository-access';
import { checkoutFingerprint, gateCounts, worktreesFingerprint } from '../../shared/visits/gate';
import { returnedNotes } from '../../shared/visits/handoff';
import { ARTIFACTS } from '../../contract/artifacts';
import { runRepoNames } from '../../shared/subtasks/repository-docs';
import { reviewDiffSection } from './review-diff';
import { detachForeign, foreignReview, interruptedAttempt, pathMount, repoMounts, retrying } from './review-input';
import type { SandboxMount } from '../../../core/files/sandbox-mount';
import type { DocumentDraft } from '../../../history/visits/visit';
import type { Opinion } from '../report/record';
import { reviewExchanges, type Exchange } from '../round/review-exchange';
import type { Reviewer } from '../report/reviewer';
import type { StepEventLog } from '../../../history/documents/step-event.log';
import { selectReviewers } from '../round/review-select';

/** What the preparation reads. */
export interface PrepareDeps {
  access: RepositoryAccess;
  flows: FlowRepository;
  documents: DocumentRepository;
  worktrees: CheckoutService;
  events: StepEventLog;
  config: AppConfig;
}

/** What the review goes on with: the checkout, the diff, the earlier answers, and which reviewers run. */
interface Preparation {
  requirements: string;
  thirdParty: boolean;
  mounts: SandboxMount[];
  /** The repository names of the run, which its mounts are made from. */
  repos: string[];
  fresh: boolean;
  retry: boolean;
  exchanges: Map<string, Exchange>;
  returned: string | null;
  diff: Awaited<ReturnType<typeof reviewDiffSection>>;
  fingerprint: string;
  kept: Opinion[];
  pending: Reviewer[];
  recovered: DocumentDraft[];
}

/** Everything before the first reviewer or report launches: the worktrees, the diff, and which reviewers run. */
export async function prepareReview(deps: PrepareDeps, notes: string | null, ctx: StepContext): Promise<Preparation> {
  const { opened, options } = ctx;
  const { key } = opened.run;
  const checkout = options.path ?? (notes?.trim() ? null : opened.run.targetPath);
  let thirdParty = Boolean(checkout);
  if (!thirdParty && !notes?.trim()) {
    if (!(await foreignReview(deps.flows, opened.run.id))) {
      throw new SwarmloopError('implementation is missing');
    }
    await detachForeign(deps.documents, deps.worktrees, opened);
    thirdParty = true;
  }
  if (checkout) {
    assertInsideWork(checkout, workRoots(deps.config));
    opened.run.targetPath = realpathSync(checkout);
  }
  const requirements = ((await ctx.reread(ARTIFACTS.requirements)) ?? '').trim() || opened.run.prompt || '';
  if (!thirdParty && !requirements.trim()) {
    throw new SwarmloopError('requirements is missing');
  }
  const repos = await runRepoNames(deps.documents, key);
  const mounts = checkout ? pathMount(checkout) : await repoMounts(deps.access, opened.run, root(deps.config), repos);
  const fresh = ((await ctx.reread(ARTIFACTS.rebaseConflict)) ?? '').trim() === 'review';
  const retry = fresh ? false : retrying(opened);
  const attemptId = retry ? interruptedAttempt(opened) : null;
  const returned = await returnedNotes(deps.documents, opened.run.id);
  const diff = await reviewDiffSection(mounts, [], opened.run.prompt);
  const fingerprint = await (opened.run.targetPath ? checkoutFingerprint : worktreesFingerprint)(
    writtenMounts(mounts).map((mount) => mount.hostPath),
  );
  const { kept, pending, recovered } = await selectReviewers(deps.documents, deps.events, {
    key,
    runId: opened.run.id,
    fresh,
    retry,
    attemptId,
    counts: (kind) => gateCounts(deps.documents, opened.run, kind, fingerprint),
  });
  return {
    requirements,
    thirdParty,
    mounts,
    repos,
    fresh,
    retry,
    exchanges: await reviewExchanges(deps.documents, opened.run.id, returned),
    returned,
    diff,
    fingerprint,
    kept,
    pending,
    recovered,
  };
}
