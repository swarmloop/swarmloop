import { realpathSync } from 'fs';
import type { DocumentRepository } from '../../../history/documents/document.repository';
import type { FlowRepository } from '../../../history/documents/flow.repository';
import type { RunEntity } from '../../../history/runs/run.entity';
import type { HeldInputs } from '../../contract/input-reader';
import type { OpenedStep } from '../../step-run';
import type { SandboxMount } from '../../../core/files/sandbox-mount';
import { ERROR_CODES } from '../../../contract/reasons/error-codes';
import { SwarmloopError } from '../../../core/errors/swarmloop-error';
import { storedState } from '../../../history/run-state';
import { blockedOnPerson } from '../../../contract/states/waits';
import { currentPlan } from '../../shared/planning/current-plan';
import { renderImplementation } from '../../implement/state/record';
import { storedProjects } from '../../../config/agents/checkout-path';
import type { CheckoutService } from '../../shared/git-work/checkout.service';
import type { RepositoryAccess } from '../../shared/git-work/repository-access';
import { handoffSection } from '../../shared/visits/handoff';
import { approvedChecklist, keptApartList } from '../code-review.prompts';
import type { CoveredRequirement } from '../../../contract/documents/requirement-list';
import { ARTIFACTS } from '../../contract/artifacts';
import { renderKeep, type KeepLine } from '../../shared/prompts/keep-lines';

/** The run's repository mounts, read only ones marked read-only except a scratch copy, which the agent may write. */
export async function repoMounts(
  access: RepositoryAccess,
  run: Pick<RunEntity, 'id' | 'key' | 'parentRunId' | 'targetPath'>,
  root: string,
  names: string[],
): Promise<SandboxMount[]> {
  const mounts = await access.mounts(run, root, run.key, names, run.targetPath);
  return mounts.map((mount) => (mount.scratch ? mount : { ...mount, readonly: true }));
}

export function pathMount(path: string): SandboxMount[] {
  return [{ hostPath: realpathSync(path), containerPath: '/work', readonly: true }];
}

export function storedCheckout(held: HeldInputs): boolean {
  return Boolean(held.run?.targetPath) && !held.has(ARTIFACTS.implementation.kind);
}

export async function foreignReview(flows: FlowRepository, runId: number): Promise<boolean> {
  return !(await flows.activePhases(runId)).includes('implementation');
}

export async function foreignReviewOf(flows: FlowRepository, held: HeldInputs): Promise<boolean> {
  return held.run ? foreignReview(flows, held.run.id) : false;
}

export async function detachForeign(
  documents: DocumentRepository,
  worktrees: CheckoutService,
  opened: OpenedStep,
): Promise<void> {
  const names = storedProjects(opened.run.projects);
  if (names.length === 0) {
    throw new SwarmloopError('projects is missing');
  }
  await worktrees.ensureDetached(opened.run, names, opened.run.prompt, true);
  await documents.putDocument(opened.run, ARTIFACTS.repos.kind, `${names.join('\n')}\n`);
}

export function retrying(opened: OpenedStep): boolean {
  if (opened.previousStep !== 'code-review') {
    return false;
  }
  if (['failed', 'running', 'stopped'].includes(opened.previousStatus)) {
    return true;
  }
  if (opened.previousStatus !== 'waiting') {
    return false;
  }
  // The run waited for a provider limit or a model host: the reviewers that answered keep their answers, the others run again.
  const held = opened.prior ? storedState(opened.prior) : null;
  const waitCode = held?.reason?.code;
  if (
    waitCode === ERROR_CODES.RUNTIME_LIMIT ||
    waitCode === ERROR_CODES.HOST_UNAVAILABLE ||
    (held && blockedOnPerson(held.state, held.reason))
  ) {
    return true;
  }
  const last = [...opened.stats].reverse().find((item) => item.step === 'code-review');
  // A visit a restart cut counts alike whether it was stored failed (a death) or interrupted (a planned restart).
  return last?.status === 'failed' || last?.killReason === 'process died';
}

/** The attempt of the code-review visit that was interrupted: its reviewer files are the only ones a recovery may read. */
export function interruptedAttempt(opened: OpenedStep): string | null {
  const last = [...opened.stats].reverse().find((item) => item.step === 'code-review');
  return last?.attemptId ?? null;
}

export async function approvedPlan(
  documents: DocumentRepository,
  key: string,
  coverage: readonly CoveredRequirement[] | null = null,
): Promise<string> {
  const plan = await currentPlan(documents, key);
  if (!plan || plan.decision !== 'approve' || plan.items.length === 0) {
    return '';
  }
  return approvedChecklist(plan.items, coverage) + keptApartList(plan.apart);
}

/** What each implement pass did, oldest first: from its stored result, or for a run from before results its `implementation` document. */
function passes(documents: { kind: string; body: string }[]): string[] {
  const results = documents.filter((item) => item.kind === ARTIFACTS.implementationResult.kind);
  const written =
    results.length > 0
      ? results.map((item) => renderImplementation(ARTIFACTS.implementationResult.parse(item.body).implementation))
      : documents.filter((item) => item.kind === ARTIFACTS.implementation.kind).map((item) => item.body);
  return written.map((body) => body.trim()).filter((body) => body !== '');
}

export function fixNotes(
  documents: { kind: string; body: string }[],
  handoff: string | null,
): { implement: string; reviewed: string } {
  const written = passes(documents);
  const implementWhat = written.length >= 2 ? written[written.length - 2] : (written.at(-1) ?? '');
  const reviewWhat = written.length >= 2 ? (written.at(-1) ?? '') : '';
  const same = reviewWhat.length > 0 && reviewWhat === implementWhat;
  return {
    implement: passNote(implementWhat, handoffSection(handoff, 'implement')),
    reviewed: passNote(same ? '' : reviewWhat, handoffSection(handoff, 'implement-improve')),
  };
}

function passNote(what: string, why: string): string {
  const parts = [what.trim() ? `What was done:\n${what.trim()}` : '', why.trim() ? `Why:\n${why.trim()}` : ''];
  return parts.filter((part) => part.length > 0).join('\n');
}

const KEEP_CHECK =
  'Check each line against the merged diff. A capability the diff breaks is a return that names the capability.';

/** The `Keep` section of a split parent's final review: the kept capabilities and how to check them. Left out with no lines. */
export function withKeep(
  sections: { heading: string; body: string }[],
  keep: KeepLine[] | null,
): { heading: string; body: string }[] {
  return keep?.length ? [...sections, { heading: 'Keep', body: `${renderKeep(keep)}\n\n${KEEP_CHECK}` }] : sections;
}
