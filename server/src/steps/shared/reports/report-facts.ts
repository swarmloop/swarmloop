import { CODE_REVIEWERS, type StoredReviewer } from '../../../contract/steps/steps';
import type { Clock } from '../../../core/clock';
import type { ReviewResult } from '../../../agent-result/definitions/review';
import { storedReview, storedReviewers } from '../../../agent-result/stored-review';
import type { CheckCommandRepository } from '../../../history/commands/check-command.repository';
import type { DocumentRepository } from '../../../history/documents/document.repository';
import type { FlowRepository } from '../../../history/documents/flow.repository';
import type { DocumentEntity, RunEntity, StepStatEntity } from '../../../history/entities';
import type { RunRepository } from '../../../history/runs/run.repository';
import type { VisitRepository } from '../../../history/visits/visit.repository';
import { ARTIFACTS } from '../../contract/artifacts';
import { reportExchanges, type ReportExchange } from './report-exchange';
import { reportPath, returnCount, returnsText, type PathStep } from './report-path';
import type { SubtaskLine } from '../../../history/runs/subtasks/line';
import { epicTotal } from '../epics/epic-total';
import { readOutcome, storedState } from '../../../history/run-state';
import { parseSubtasks, SUBTASKS_KIND } from '../../../contract/steps/subtask';
import { readStored } from './report-stored';
import { requirementsFact } from '../requirement-reads/requirements-fact';

export type { PathStep } from './report-path';

export type Verdict = 'ready' | 'waiting' | 'sent-back' | 'ci-failed' | 'merged' | 'closed';

/** What one reviewer decided, and the finding implement did not fix when the run has one. */
export interface ReviewerFact {
  name: StoredReviewer;
  decision: 'ok' | 'return' | null;
  exchange: ReportExchange | null;
}

/** A review of the round being written, which is not stored yet. */
export interface RoundReview {
  name: string;
  result: ReviewResult;
}

/** What the server knows of a run for its report. A fact it cannot read is null and shows as `—`. */
export interface ReportFacts {
  verdict: Verdict;
  requirements: { met: number; total: number } | null;
  checks: { passed: number; total: number } | null;
  ci: 'passed' | 'failed' | 'waiting' | null;
  review: { ok: number; total: number } | null;
  returns: { count: number; fixed: boolean };
  durationMs: number | null;
  path: PathStep[];
  reviewers: ReviewerFact[];
  /** Set only for a split parent: tasks merged of all, and one line per task. */
  tasks?: { merged: number; total: number; lines: string[] } | null;
}

export interface ReportFactsDeps {
  documents: DocumentRepository;
  visits: VisitRepository;
  flows: FlowRepository;
  checkCommands: CheckCommandRepository;
  runs: RunRepository;
  clock: Clock;
}

interface StoredDocument {
  stepStatId: number;
  kind: string;
  body: string;
}

const MISSING = '—';

function latest(documents: StoredDocument[], kind: string): StoredDocument | undefined {
  return [...documents].reverse().find((document) => document.kind === kind);
}

async function checksFact(deps: ReportFactsDeps, runId: number): Promise<ReportFacts['checks']> {
  const rows = await deps.checkCommands.list(runId);
  const attempt = rows.at(-1)?.attemptId;
  const counted = rows.filter((row) => row.attemptId === attempt && !row.skipped);
  return counted.length > 0
    ? { passed: counted.filter((row) => row.status === 'passed').length, total: counted.length }
    : null;
}

/** CI as of the last pipeline log written after the last review. A round being written has none yet. */
function ciFact(
  documents: StoredDocument[],
  reviewVisit: number,
  phases: readonly string[],
  inRound: boolean,
): ReportFacts['ci'] {
  const log = inRound ? undefined : latest(documents, ARTIFACTS.pipelineLog.kind);
  // The registry reads the labels of its own log: `pass`, `fail: <job>`, or the first line of any other.
  const result = log && log.stepStatId > reviewVisit ? ARTIFACTS.pipelineLog.summarize(log.body) : '';
  if (result === 'pass') {
    return 'passed';
  }
  if (result.startsWith('fail')) {
    return 'failed';
  }
  return phases.includes('ci') ? 'waiting' : null;
}

const mergedRun = (run: Pick<RunEntity, 'mergeOutcome'>): boolean => 'merged' in (readOutcome(run.mergeOutcome) ?? {});

/** The verdict the run page shows: `merged` or `closed` once the run's outcome says so, else the verdict of the facts. */
export function pageVerdict(run: RunEntity, verdict: Verdict): Verdict {
  if (mergedRun(run)) return 'merged';
  const outcome = readOutcome(run.mergeOutcome);
  return outcome && 'closed' in outcome ? 'closed' : verdict;
}

/** One line of a task of a split parent: its title, its state and its returns. */
async function taskLine(deps: ReportFactsDeps, child: SubtaskLine, title: string | undefined): Promise<string> {
  const documents = await deps.documents.listDocuments(child.id);
  const path = reportPath(await deps.visits.listStats(child.id), documents);
  return `${title ?? MISSING}: ${mergedRun(child) ? 'merged' : storedState(child).state}, ${returnsText(returnCount(path))}`;
}

/** The tasks of a split parent from its subtask runs. Undefined for a run without any. */
async function tasksFact(
  deps: ReportFactsDeps,
  documents: StoredDocument[],
  children: SubtaskLine[],
): Promise<ReportFacts['tasks']> {
  if (children.length === 0) {
    return undefined;
  }
  const titles = parseSubtasks(latest(documents, SUBTASKS_KIND)?.body ?? null);
  const lines = await Promise.all(
    children.map((child) => taskLine(deps, child, titles.find((task) => task.id === child.taskId)?.title)),
  );
  const merged = children.filter(mergedRun).length;
  return { merged, total: children.length, lines };
}

function verdictOf(reviewers: ReviewerFact[], ci: ReportFacts['ci']): Verdict {
  if (reviewers.some((reviewer) => reviewer.decision === 'return')) {
    return 'sent-back';
  }
  return ci === 'failed' ? 'ci-failed' : ci === 'waiting' ? 'waiting' : 'ready';
}

/** The documents and visits of a run that a caller has already read, so the facts do not read them again. */
export interface HeldRun {
  documents: DocumentEntity[];
  stats: StepStatEntity[];
}

/**
 * The facts of a run's report, from its stored documents and visits, or from `held` when the caller has read them.
 * `round` holds the reviews of a round whose documents are not stored yet; they stand in for the stored ones.
 */
export async function readReportFacts(
  deps: ReportFactsDeps,
  run: RunEntity,
  round: RoundReview[] = [],
  held?: HeldRun,
): Promise<ReportFacts> {
  const documents = held?.documents ?? (await deps.documents.listDocuments(run.id));
  const stats = held?.stats ?? (await deps.visits.listStats(run.id));
  const phases = await deps.flows.activePhases(run.id);
  const exchanges = reportExchanges(documents);
  const decided = (name: string): ReviewResult | null =>
    round.find((item) => item.name === name)?.result ?? readStored(() => storedReview(name, documents));
  // The reviewers of the run's own round when it has one; else the ones its stored reviews were written by.
  const reviewerNames = round.length > 0 ? CODE_REVIEWERS : storedReviewers(documents);
  const reviewers = reviewerNames.map((name): ReviewerFact => {
    const decision = decided(name)?.decision ?? null;
    return { name, decision, exchange: decision === 'return' ? (exchanges.get(name) ?? null) : null };
  });
  const decisions = reviewers.filter((reviewer) => reviewer.decision !== null);
  const reviewVisit = [...stats].reverse().find((stat) => stat.step === 'code-review')?.id ?? 0;
  const ci = ciFact(documents, reviewVisit, phases, round.length > 0);
  const path = reportPath(stats, documents);
  const children = await deps.runs.childLines(run);
  const epic = epicTotal(run, children, deps.clock.now()).epic;
  const end = run.doneAt ? Date.parse(run.doneAt) : deps.clock.now();
  const start = Date.parse(run.createdAt);
  return {
    verdict: verdictOf(reviewers, ci),
    requirements: requirementsFact(documents, decided('requirements')?.requirements),
    checks: await checksFact(deps, run.id),
    ci,
    review:
      decisions.length > 0
        ? { ok: decisions.filter((reviewer) => reviewer.decision === 'ok').length, total: decisions.length }
        : null,
    returns: returnCount(path),
    durationMs: epic ? epic.durationMs : Number.isNaN(start) || Number.isNaN(end) ? null : Math.max(0, end - start),
    path,
    reviewers,
    ...(children.length > 0 ? { tasks: await tasksFact(deps, documents, children) } : {}),
  };
}
