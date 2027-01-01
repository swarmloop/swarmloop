import type { StepView, VisitView } from '../../contract/api';
import { isReviewStep, requireReviewer, STORED_REVIEWERS, type StepName } from '../../contract/steps/steps';
import type { Clock } from '../../core/clock';
import { reviewKinds } from '../../agent-result/stored-review';
import type { ExchangeLog } from '../../history/agent-calls/agent-call';
import type { CheckCommandRepository } from '../../history/commands/check-command.repository';
import type { DocumentRepository } from '../../history/documents/document.repository';
import type {
  CheckCommandEntity,
  DocumentEntity,
  ResourceSampleEntity,
  RunEntity,
  StepStatEntity,
} from '../../history/entities';
import type { RunRepository } from '../../history/runs/run.repository';
import type { LatestRow, StepStatuses } from '../../history/step-status';
import type { VisitRepository } from '../../history/visits/visit.repository';
import type { AppConfig } from '../../config/env/env';
import { returnKinds } from '../../steps/shared/visits/handoff';
import type { RunReport } from '../../steps/shared/reports/run-report';
import type { HeldRun } from '../../steps/shared/reports/report-facts';
import { withReturnNotes } from '../run-view/visits/documents';
import type { ReviewerSteps } from '../run-view/visits/reviewer-steps';
import { commandViewsOf, reviewChecks } from '../run-view/visits/visit-parts';
import { STEP_KINDS } from '../run-view/run-view.types';
import { requireRun, type stepMeta } from './run';
import { runningStepVisit, storedStepVisits, type StepVisitDeps, type StoredVisitSources } from './step-visits';

/** What the page of a step reads from. */
export interface StepDetailSources {
  runs: RunRepository;
  documents: DocumentRepository;
  visits: VisitRepository;
  checkCommands: CheckCommandRepository;
  runReport: RunReport;
  reviewers: ReviewerSteps;
  visitDeps: StepVisitDeps;
  statuses: Pick<StepStatuses, 'latest'>;
  config: AppConfig;
  clock: Clock;
  meta: (run: RunEntity, name: string) => ReturnType<typeof stepMeta>;
}

/** What a step says of itself and how far the run's events go. */
type StepMeta = Awaited<ReturnType<typeof stepMeta>>;

/** What the page of a step is built from, as its watch keeps it. */
export interface StepSources {
  run: RunEntity;
  name: string;
  /** The visit rows of the step, oldest first; a review step also holds those of the code review its visits are built from. */
  stats: StepStatEntity[];
  /** The documents of the kinds the page reads, oldest first. */
  documents: DocumentEntity[];
  exchanges: ExchangeLog;
  samples: ResourceSampleEntity[];
  /** The commands of the checks step; none for any other step. */
  commands: CheckCommandEntity[];
  /** The stored visits, one per visit row of the step. */
  visits: VisitView[];
  /** The visit running now. */
  running: VisitView | null;
  /** The newest status row of the step; none when the step has no row yet. */
  row: LatestRow | undefined;
  /** The code review's report; none for any other step. */
  report: string | null;
  meta: StepMeta;
}

/** The kinds of document the parts of a step's page read. */
export function stepKinds(step: string): string[] {
  if (isReviewStep(step)) {
    return [...reviewKinds(requireReviewer(step)), 'error'];
  }
  const name = step as StepName;
  const kinds = [...(STEP_KINDS[name] ?? []), 'error', 'interruption'];
  if (name === 'implement' || name === 'implement-improve') {
    kinds.push(...returnKinds());
  }
  if (name === 'code-review') {
    kinds.push(...STORED_REVIEWERS.flatMap(reviewKinds));
  }
  return [...new Set(kinds)];
}

/** True when a visit row is one the page of the step is built from. */
export function isOfStep(name: string, stat: StepStatEntity): boolean {
  return stat.step === name || (isReviewStep(name) && stat.step === 'code-review');
}

/** What a step's stored visits are built from. */
export function visitSourcesOf(sources: StepDetailSources, kept: StepSources): StoredVisitSources {
  const { run, name, stats, documents, exchanges, samples } = kept;
  return {
    run,
    name,
    stats,
    documents,
    exchanges,
    samples,
    config: sources.config,
    kinds: [...(STEP_KINDS[name as StepName] ?? []), 'error'],
  };
}

/** The visits of a step built again from the rows it keeps: the stored ones and the one running now. */
export async function withVisits(
  sources: StepDetailSources,
  kept: StepSources,
  /** The run's visit rows, when the caller has read them: the last one ends where the running visit's wait begins. */
  runStats?: StepStatEntity[],
): Promise<StepSources> {
  if (isReviewStep(kept.name)) {
    const built = await sources.reviewers.visitsOf(
      kept.run,
      kept.name,
      kept.documents,
      kept.stats,
      kept.row,
      runStats && (runStats.at(-1) ?? null),
    );
    const running = built.at(-1)?.id === -1 ? (built.pop() ?? null) : null;
    return { ...kept, visits: built, running };
  }
  return {
    ...kept,
    visits: await storedStepVisits(sources.visitDeps, visitSourcesOf(sources, kept)),
    running: await runningStepVisit(
      sources.visitDeps,
      kept.run,
      kept.name,
      kept.row,
      kept.stats,
      runStats && (runStats.at(-1) ?? null),
    ),
  };
}

/** The report of the code review's page; none for another step. `held` is what the page has read of the run. */
export async function reportOf(
  sources: StepDetailSources,
  run: RunEntity,
  name: string,
  held?: HeldRun,
): Promise<string | null> {
  return name === 'code-review' ? sources.runReport.renderForPage(run, held) : null;
}

/** Reads everything the page of a step is built from. */
export async function readStepSources(sources: StepDetailSources, key: string, name: string): Promise<StepSources> {
  const run = await requireRun(sources.runs, key);
  const runStats = await sources.visits.listStats(run.id);
  // The code review's page shows the report of the whole run, so it reads the run's documents once for both.
  const all = name === 'code-review' ? await sources.documents.listDocuments(run.id) : null;
  const wanted = new Set(stepKinds(name));
  const documents = all
    ? all.filter(({ kind }) => wanted.has(kind))
    : await sources.documents.documentsOfKinds(run.id, [...wanted]);
  const stats = runStats.filter((stat) => isOfStep(name, stat));
  const ids = isReviewStep(name) ? [] : stats.map((stat) => stat.id);
  const row = (await sources.statuses.latest(run.id)).get(name);
  return withVisits(
    sources,
    {
      run,
      name,
      stats,
      documents,
      exchanges: await sources.visits.exchangeLog(ids),
      samples: await sources.visits.listSamples(ids),
      commands: name === 'checks' ? await sources.checkCommands.list(run.id) : [],
      visits: [],
      running: null,
      row,
      report: await reportOf(sources, run, name, all ? { documents: all, stats: runStats } : undefined),
      meta: await sources.meta(run, name),
    },
    runStats,
  );
}

/** The page of one step of a run: its visits, and the commands, checks and report of the steps that have them. */
export function stepViewFrom(kept: StepSources, now: number): StepView {
  const { name, documents } = kept;
  // The return notes are laid on the last visit, so the kept visits are copied.
  const visits = [...kept.visits, ...(kept.running ? [kept.running] : [])].map((visit) => ({ ...visit }));
  return {
    step: name,
    ...kept.meta,
    visits: withReturnNotes(name, visits, documents, now),
    ...(name === 'checks' ? { commands: commandViewsOf(kept.commands) } : {}),
    checks: name === 'code-review' ? reviewChecks(documents) : [],
    ...(kept.report ? { report: kept.report } : {}),
  };
}

/** The page of one step of a run, read whole. */
export async function readStepDetail(sources: StepDetailSources, key: string, step: string): Promise<StepView> {
  if (isReviewStep(step)) {
    return sources.reviewers.step(key, step);
  }
  return stepViewFrom(await readStepSources(sources, key, step), sources.clock.now());
}
