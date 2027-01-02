import type { RunEntity } from '../../history/entities';
import type { AttachmentStore } from '../../history/files/attachment-store';
import type { PlanChatStore } from '../../history/backlog/plan-chat.store';
import type { Clock } from '../../core/clock';
import type { StepResult } from '../contract/step-contract';
import type { PlanResult } from '../../agent-result/definitions/plan/plan';
import { ARTIFACTS } from '../contract/artifacts';
import { assumptions } from '../shared/visits/handoff';
import { gapLines, type correctCoverage } from '../shared/planning/coverage-correction';
import { coverageOf } from '../shared/requirement-reads/requirement-coverage';
import { pageOutputs, pageWrite, pagesAfter, recordPageChanges } from '../shared/screens/page-write';
import type { RepositoryDocs } from '../shared/subtasks/repository-docs';
import type { ModelStepContext } from '../agent-step';
import { renderQuestions } from '../research/record';
import { buildGraph, isSplit, planItemsFromTasks, splitOutputs } from './tasks';
import { planFields, renderSummary, withPlan } from './record';
import { splitFacts } from './task-depth';
import { withDrawings } from './visit-launch';
import type { PlanVisit } from './visit-state';
import type { LooksDeps } from './drawings/approved-image';
import { approvedDrawings } from './drawings/approved-drawings';

/** What a finished plan is built with: the looks' reads, the repositories' documents, the plan chat and the clock. */
export interface PlanDoneDeps {
  looks: LooksDeps;
  files: AttachmentStore | undefined;
  repositoryDocs: Pick<RepositoryDocs, 'of'>;
  planChat: PlanChatStore | undefined;
  clock: Clock;
}

/** The step result of a plan that is done: the requirements with the plan, the result with its looks, the page changes and the split. */
export async function planDone(
  deps: PlanDoneDeps,
  input: { requirements: string },
  ctx: ModelStepContext,
  visit: PlanVisit,
  coverage: Awaited<ReturnType<typeof correctCoverage<PlanResult>>> | null,
  first: PlanResult,
  assumedQuestions: Parameters<typeof renderQuestions>[0],
): Promise<StepResult> {
  const { limits } = visit;
  const result = await withDrawnLooks(
    deps,
    ctx.opened.run,
    withDrawings(coverage?.value ?? first, first.drawings),
    visit,
  );
  const gaps = gapLines(coverage?.problems ?? []);
  const graph = isSplit(result) ? buildGraph(result, await deps.repositoryDocs.of(visit.names)) : null;
  const fields = graph
    ? planFields(planItemsFromTasks(graph.tasks))
    : planFields(result.plan, result.name, result.overview);
  const named = await visit.pages.ownLooks(result.approvedLooks ?? []);
  const written = pageWrite(visit.pages, result, named);
  await recordPageChanges(deps.planChat, ctx.opened.run.key, fields.items, written.changes, deps.clock.iso());
  const summary = renderSummary(result.summary, fields.items);
  const assumed = assumedQuestions?.length ? assumptions(renderQuestions(assumedQuestions)) : '';
  const notes = [...gaps, ...(assumed ? [assumed] : [])];
  return {
    route: { to: 'next' },
    summary: [`${ctx.opened.startedAt} plan done`, ...fields.items, ...gaps].join('\n'),
    outputs: [
      { artifact: ARTIFACTS.requirements, value: withPlan(input.requirements, fields) },
      { artifact: ARTIFACTS.planResult, value: result },
      ...pageOutputs(written),
      ...(limits.maySplit ? splitOutputs(graph) : []),
      ...(coverage
        ? [{ artifact: ARTIFACTS.requirementCoverage, value: coverageOf(coverage.list, coverage.units) }]
        : []),
    ],
    handoff: notes.length > 0 ? [summary.trimEnd(), ...notes].join('\n') : summary,
    ...(limits.maySplit && graph ? { facts: splitFacts(graph.tasks) } : {}),
  };
}

/**
 * The result with the approved looks of its drawn pictures added after the person's: their renders are copied into the
 * run's attachments here, before the looks are resolved. A drawing makes a look only for a page the checked list keeps
 * after the result's changes, so a take-off lasts. Without an attachment store the result stays as it is.
 */
async function withDrawnLooks(
  deps: PlanDoneDeps,
  run: RunEntity,
  result: PlanResult,
  visit: PlanVisit,
): Promise<PlanResult> {
  if (!deps.files) return result;
  const looks = { ...deps.looks, files: deps.files };
  const allowed = pagesAfter(visit.pages, result);
  const record = await visit.drawingRecord();
  const drawn = await approvedDrawings(looks, run, record, result.approvedLooks, result.drawings, allowed);
  return drawn.length > 0 ? { ...result, approvedLooks: [...(result.approvedLooks ?? []), ...drawn] } : result;
}
