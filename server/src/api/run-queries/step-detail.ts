import { BadRequestException } from '@nestjs/common';
import type { StepView } from '../../contract/api';
import { isReviewStep } from '../../contract/steps/steps';
import type { Clock } from '../../core/clock';
import { isStep } from '../../core/errors/pipeline-result';
import type { CheckCommandRepository } from '../../history/commands/check-command.repository';
import type { DocumentRepository } from '../../history/documents/document.repository';
import type { RunEntity } from '../../history/entities';
import type { RunRepository } from '../../history/runs/run.repository';
import type { VisitRepository } from '../../history/visits/visit.repository';
import type { AppConfig } from '../../config/env/env';
import type { RunReport } from '../../steps/shared/reports/run-report';
import { withReturnNotes } from '../run-view/visits/documents';
import type { ReviewerSteps } from '../run-view/visits/reviewer-steps';
import { commandViewsOf, reviewChecks } from '../run-view/visits/visit-parts';
import { STEP_KINDS } from '../run-view/run-view.types';
import { outputsOf } from './log';
import { requireRun, type stepMeta } from './run';
import { stepVisits, type StepVisitDeps } from './visit-reads/step-visits';

/** What the page of a step reads from. */
interface StepDetailSources {
  runs: RunRepository;
  documents: DocumentRepository;
  visits: VisitRepository;
  checkCommands: CheckCommandRepository;
  runReport: RunReport;
  reviewers: ReviewerSteps;
  visitDeps: StepVisitDeps;
  config: AppConfig;
  clock: Clock;
  meta: (run: RunEntity, name: string) => ReturnType<typeof stepMeta>;
}

/** The page of one step of a run: its visits, and the commands, checks and report of the steps that have them. */
export async function readStepDetail(sources: StepDetailSources, key: string, name: string): Promise<StepView> {
  if (isReviewStep(name)) {
    return sources.reviewers.step(key, name);
  }
  if (!isStep(name)) {
    throw new BadRequestException(`${name} is unknown`);
  }
  const run = await requireRun(sources.runs, key);
  const documents = await sources.documents.listDocuments(run.id);
  const runStats = await sources.visits.listStats(run.id);
  const stats = runStats.filter((stat) => stat.step === name);
  const exchanges = await sources.visits.exchangeLog(stats.map((stat) => stat.id));
  const samples = await sources.visits.listSamples(stats.map((stat) => stat.id));
  const kinds = [...(STEP_KINDS[name] ?? []), 'error'];
  const outputs = await outputsOf(sources.config, run, runStats, false);
  const visits = await stepVisits(sources.visitDeps, {
    run,
    name,
    stats,
    documents,
    exchanges,
    samples,
    outputs,
    kinds,
  });
  const report = name === 'code-review' ? await sources.runReport.renderForPage(run) : null;
  return {
    step: name,
    ...(await sources.meta(run, name)),
    visits: withReturnNotes(name, visits, documents, sources.clock.now()),
    ...(name === 'checks' ? { commands: commandViewsOf(await sources.checkCommands.list(run.id)) } : {}),
    checks: name === 'code-review' ? reviewChecks(documents) : [],
    ...(report ? { report } : {}),
  };
}
