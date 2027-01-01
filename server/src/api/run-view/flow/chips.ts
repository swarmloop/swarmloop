import type { DocumentEntity, StepStatEntity } from '../../../history/entities';
import type { RunRow } from '../../../history/runs/reads/listed-runs';
import { isReviewStep, requireReviewer } from '../../../contract/steps/steps';
import { ARTIFACTS } from '../../../steps/contract/artifacts';
import { storedReview, storedReviewers } from '../../../agent-result/stored-review';
import { LIMIT_VISIT } from '../../../history/visits/visit.repository';
import type { LatestRow } from '../../../history/step-status';
import { wordList } from '../../../core/runtime/word-list';

/** How many launches a step of a run had: what the step's row counts. */
export type LaunchCounts = (key: string, step: string) => Promise<number>;

/** For a caller that has no row to read: no step launched. */
const noLaunches: LaunchCounts = () => Promise.resolve(0);

/** The latest decision stored for a reviewer: its result, or for an older run its rendered review. */
function storedDecision(documents: DocumentEntity[], reviewer: string): 'ok' | 'return' | null {
  return storedReview(reviewer, documents)?.decision ?? null;
}

/** `ok` is done, `return` is returned, and anything else is what the caller says. */
export function decisionStatus(decision: 'ok' | 'return' | null, otherwise: string): string {
  return decision === 'ok' ? 'done' : decision === 'return' ? 'returned' : otherwise;
}

/**
 * The badge is the visit the detail lists. A relaunch inside that visit does not raise it. The visits of an agent step
 * are its agent visits, and a stored one with no launch record stays 0. A server step runs no agent: its visits are the
 * stored ones, and it needs no launch record. A reviewer's badge is its stored visits, plus the visit that runs now when
 * its own row is open and running.
 */
export async function chipAttempts(
  name: string,
  run: RunRow,
  stats: StepStatEntity[],
  documents: DocumentEntity[],
  row: LatestRow | undefined,
  serverSteps: ReadonlySet<string> = new Set(),
  launches: LaunchCounts = noLaunches,
): Promise<number> {
  if (isReviewStep(name)) {
    return reviewerAttempts(name, stats, documents) + (isRunning(row) ? 1 : 0);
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

/** A row that is open and reads running: its visit runs now. */
function isRunning(row: LatestRow | undefined): boolean {
  return row?.open === true && row.status === 'running';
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

/** What the report's card shows: its stored word, its attempts, and the note of the reviewers it waits for. */
interface ReportCard {
  status: string;
  current: boolean;
  attempts: number;
  note?: string;
}

/**
 * The report's card. Its attempts are the report visits stored, plus the one that runs now when its row is open and
 * running. A report that waits says whom: the reviewers still working (`working`).
 */
export function reportCard(
  status: string,
  stats: StepStatEntity[],
  documents: DocumentEntity[],
  row: LatestRow | undefined,
  working: string[],
): ReportCard {
  const attempts = ownedVisits(stats, documents, 'review_report') + (isRunning(row) ? 1 : 0);
  const waits = status === 'waiting' && working.length > 0;
  return {
    status,
    current: status === 'running' || status === 'preparing',
    attempts,
    ...(waits ? { note: `waits for ${wordList(working)}` } : {}),
  };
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
