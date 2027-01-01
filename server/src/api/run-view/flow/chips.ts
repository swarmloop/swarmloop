import type { DocumentEntity, StepStatEntity } from '../../../history/entities';
import type { RunRow } from '../../../history/runs/reads/listed-runs';
import { isReviewStep, pipelineStepOf, requireReviewer } from '../../../contract/steps/steps';
import { ARTIFACTS } from '../../../steps/contract/artifacts';
import { reviewAdmitted, reviewLaunch, type ReviewReads } from './review-launch';
import { storedReview, storedReviewers } from '../../../agent-result/stored-review';
import { LIMIT_VISIT } from '../../../history/visits/visit.repository';
import { isWaiting } from '../../../history/stats/finished';
import type { RelaunchView } from '../../../contract/commands/relaunch';
import { stepStatus, latest } from '../status';
import type { FlowView } from '../../../contract/api';
import { REVIEW_KINDS } from '../run-view.types';
import type { OpenReviewRound } from '../../../steps/shared/review-rounds/open-review-rounds';
import { wordList } from '../../../core/runtime/word-list';

/** How many launches a step of a run had: what the step's row counts. */
export type LaunchCounts = (key: string, step: string) => Promise<number>;

/** For a caller that has no row to read: no step launched. */
const noLaunches: LaunchCounts = () => Promise.resolve(0);

/** True while code-review runs: its reviewers and its report belong to the round that began at `stepStartedAt`. */
function roundOpen(run: RunRow): boolean {
  return run.status === 'running' && run.currentStep === 'code-review';
}

/** The latest decision stored for a reviewer: its result, or for an older run its rendered review. */
function storedDecision(documents: DocumentEntity[], reviewer: string): 'ok' | 'return' | null {
  return storedReview(reviewer, documents)?.decision ?? null;
}

/** `ok` is done, `return` is returned, and anything else is what the caller says. */
export function decisionStatus(decision: 'ok' | 'return' | null, otherwise: string): string {
  return decision === 'ok' ? 'done' : decision === 'return' ? 'returned' : otherwise;
}

export function chipStatus(
  name: string,
  run: RunRow,
  stat: StepStatEntity | undefined,
  documents: DocumentEntity[],
  round: { attempts: number; status: string } | null,
  /** What the stored events say of a reviewer that has no stored visit of its own, when no round is open. */
  seen: ReviewSeen = NOT_SEEN,
  relaunch?: RelaunchView,
): string {
  if (!isReviewStep(name)) {
    return stepStatus(pipelineStepOf(name), run, stat, relaunch);
  }
  if (round) {
    return round.status;
  }
  const status =
    stat?.step === name
      ? storedReviewerStatus(stat, documents, requireReviewer(name))
      : storedReviewerChip(documents, name, seen);
  return settledEarlier(run, status);
}

/** A return from before the round that runs now was answered by implement: it reads like any finished step. */
function settledEarlier(run: RunRow, status: string): string {
  return roundOpen(run) && status === 'returned' ? 'done' : status;
}

function storedReviewerChip(documents: DocumentEntity[], name: string, seen: ReviewSeen): string {
  return decisionStatus(storedDecision(documents, requireReviewer(name)), seen.started ? 'failed' : 'idle');
}

/** What a reviewer's stored events say of the attempts the flow knows: whether it launched in one of them. */
interface ReviewSeen {
  started: boolean;
}

const NOT_SEEN: ReviewSeen = { started: false };

/** True while code-review is open and none of its reviewers or its report has launched in this round: the step is still preparing. */
export async function reviewPreparing(reads: ReviewReads, run: RunRow): Promise<boolean> {
  if (!roundOpen(run)) {
    return false;
  }
  const names = [...REVIEW_KINDS.map((kind) => `code-review-${kind.slice('review_'.length)}`), 'code-review-report'];
  const launches = await Promise.all(names.map((name) => reviewLaunch(reads, run, name)));
  return launches.every((launch) => launch.state === 'none');
}

/**
 * Where a reviewer or the report stands in the open round, from its stored launch events in this round only: running
 * once it launched, until its visit is stored and the stored review answers; preparing while only its call row exists.
 */
async function roundStanding(
  reads: ReviewReads,
  run: RunRow,
  name: string,
  prior: number,
  preparing: boolean,
): Promise<{ attempts: number; status: string }> {
  if ((await reviewLaunch(reads, run, name)).state !== 'none') {
    return { attempts: prior + 1, status: 'running' };
  }
  return { attempts: prior, status: preparing || (await reviewAdmitted(reads, run, name)) ? 'preparing' : 'running' };
}

/** The report once its visit is stored under the attempt that runs now: its decision is the stored verdict of the angles. */
function storedReport(
  run: RunRow,
  stats: StepStatEntity[],
  documents: DocumentEntity[],
  attempts: number,
): { attempts: number; status: string } | null {
  const visit = stats.find((stat) => stat.step === 'code-review' && stat.attemptId === run.activeAttempt);
  if (!visit || run.activeAttempt === null) {
    return null;
  }
  const own = documents.filter((document) => document.stepStatId === visit.id);
  return { attempts, status: decisionStatus(angleVerdict(own), 'failed') };
}

/** A due report whose own agent has not started waits for the reviewers that still run. */
function waitingReport(attempts: number, working: string[]): FlowView['phases'][number]['steps'][number] {
  return {
    name: 'code-review',
    status: 'waiting',
    current: false,
    attempts,
    ...(working.length > 0 ? { note: `waits for ${wordList(working)}` } : {}),
  };
}

/**
 * The report is written after the angles. Until its own agent starts in the open round it waits; then it is
 * working until its own decision arrives. A round that does not write it shows what is stored.
 */
export async function reportChip(
  run: RunRow,
  stats: StepStatEntity[],
  documents: DocumentEntity[],
  reads: ReviewReads,
  preparing = false,
  round?: OpenReviewRound,
  working: string[] = [],
): Promise<FlowView['phases'][number]['steps'][number]> {
  const saved = reportAttempts(stats, documents);
  if (roundOpen(run) && round?.reportDue && !round.reportStarted) {
    return waitingReport(saved, working);
  }
  if (roundOpen(run) && (!round || round.reportDue)) {
    const standing =
      storedReport(run, stats, documents, saved) ??
      (await roundStanding(reads, run, 'code-review-report', saved, round ? false : preparing));
    return {
      name: 'code-review',
      status: standing.status,
      current: standing.status === 'running' || standing.status === 'preparing',
      attempts: standing.attempts,
    };
  }
  const verdict = angleVerdict(documents);
  const visit = stats.filter((item) => item.step === 'code-review').at(-1);
  const loopStatus = stepStatus('code-review', run, visit);
  const shown = settledEarlier(
    run,
    decisionStatus(verdict, (latest(documents, 'review_report') ?? '').trim() ? 'done' : 'idle'),
  );
  const status =
    run.currentStep !== 'code-review' && (loopStatus === 'failed' || loopStatus === 'returned') ? loopStatus : shown;
  return { name: 'code-review', status, current: false, attempts: saved };
}

/**
 * The badge is the visit the detail lists. A relaunch inside that visit does not raise it. The visits of an agent step
 * are its agent visits, and a stored one with no launch record stays 0. A server step runs no agent: its visits are the
 * stored ones, and it needs no launch record.
 */
export async function chipAttempts(
  name: string,
  run: RunRow,
  stats: StepStatEntity[],
  documents: DocumentEntity[],
  round: { attempts: number; status: string } | null,
  serverSteps: ReadonlySet<string> = new Set(),
  launches: LaunchCounts = noLaunches,
): Promise<number> {
  if (isReviewStep(name)) {
    return round ? round.attempts : reviewerAttempts(name, stats, documents);
  }
  const own = stats.filter((stat) => stat.step === name);
  const last = serverSteps.has(name) ? own.length : agentVisits(own);
  if (run.status === 'running' && run.currentStep === name) {
    return last + 1;
  }
  if (last === 0 || serverSteps.has(name)) {
    return last;
  }
  return (await launches(run.key, name)) === 0 ? 0 : last;
}

/**
 * The visits of a step in which an agent ran: a stat that names a model. A pass that only waits, such as an epic's
 * implement waiting for its tasks, names none and is no visit. A launch that ended on a provider limit and the one
 * after it are one visit.
 */
function agentVisits(own: StepStatEntity[]): number {
  const agent = own.filter((stat) => stat.model);
  const stopped = (stat: StepStatEntity): boolean =>
    stat.status === LIMIT_VISIT.status && stat.killReason === LIMIT_VISIT.killReason;
  return agent.filter((stat) => !stopped(stat)).length + (agent.length > 0 && stopped(agent[agent.length - 1]) ? 1 : 0);
}

/** The stored visits of a reviewer: its own, or the code-review visits that hold a document of its kind. */
function reviewerAttempts(name: string, stats: StepStatEntity[], documents: DocumentEntity[]): number {
  const own = stats.filter((stat) => stat.step === name);
  return own.length > 0 ? (own.at(-1)?.attempt ?? 0) : ownedVisits(stats, documents, `review_${requireReviewer(name)}`);
}

function ownedVisits(stats: StepStatEntity[], documents: DocumentEntity[], kind: string): number {
  return stats.filter(
    (stat) =>
      stat.step === 'code-review' &&
      documents.some((document) => document.stepStatId === stat.id && document.kind === kind),
  ).length;
}

/** This reviewer's chip while the code-review round is open, from this round only. Null when no round is open or the open round does not run it. */
export async function reviewerRound(
  name: string,
  run: RunRow,
  stats: StepStatEntity[],
  documents: DocumentEntity[],
  reads: ReviewReads,
  preparing = false,
  round?: OpenReviewRound,
): Promise<{ attempts: number; status: string } | null> {
  if (!roundOpen(run) || (round && !round.reviewers.includes(requireReviewer(name)))) {
    return null;
  }
  const last = stats.filter((stat) => stat.step === name).at(-1);
  if (last && run.stepStartedAt && last.stepStartedAt === run.stepStartedAt) {
    return { attempts: last.attempt, status: storedReviewerStatus(last, documents, requireReviewer(name)) };
  }
  const prior = reviewerAttempts(name, stats, documents);
  return roundStanding(reads, run, name, prior, preparing);
}

function storedReviewerStatus(stat: StepStatEntity, documents: DocumentEntity[], reviewer: string): string {
  const decision = storedDecision(
    documents.filter((document) => document.stepStatId === stat.id),
    reviewer,
  );
  if (decision) {
    return decisionStatus(decision, 'done');
  }
  if (stat.status === 'failed' || stat.status === 'blocked') {
    return 'failed';
  }
  // A reviewer that a provider limit stopped waits for the limit to end. It did not fail.
  return isWaiting(stat.status) || stat.status === LIMIT_VISIT.status ? 'waiting' : 'done';
}

function reportAttempts(stats: StepStatEntity[], documents: DocumentEntity[]): number {
  return ownedVisits(stats, documents, 'review_report');
}

/** The verdict of the angles that decided: return when one of them returned, else ok, else null. */
function angleVerdict(documents: DocumentEntity[]): 'ok' | 'return' | null {
  const decisions = storedReviewers(documents)
    .map((reviewer) => storedDecision(documents, reviewer))
    .filter((item): item is 'ok' | 'return' => item !== null);
  if (decisions.length === 0) {
    return null;
  }
  return decisions.some((item) => item === 'return') ? 'return' : 'ok';
}

/**
 * The verdict a code-review visit shows. A visit that returned the run stores the return notes it sent, so it is a return
 * whatever its own reviews say: a ruled-out finding is stored as ok on the visit that sends the run back.
 */
export function visitVerdict(owned: DocumentEntity[]): 'ok' | 'return' | null {
  const returned = owned.some((document) => document.kind === ARTIFACTS.return.kind && document.body.trim() !== '');
  return returned ? 'return' : angleVerdict(owned);
}

export function decisionLine(body: string): string | null {
  const line = body
    .split('\n')
    .map((item) => item.trim())
    .filter((item) => item.startsWith('decision:') || item.startsWith('result:'))
    .pop();
  return line ?? null;
}
