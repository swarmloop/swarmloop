import { effortFields } from '../../../contract/steps/effort';
import type { EffortFields } from '../../../contract/steps/effort';
import { agentFor } from '../../../config/agents/agents';
import { basename } from 'path';
import type { AgentRunResult } from '../../../agent/run/result';
import type { SwarmloopEnv } from '../../../config/env/env';
import type { DocumentRepository } from '../../../history/documents/document.repository';
import type { DocumentDraft } from '../../../history/visits/visit';
import type { OpenedStep } from '../../step-run';
import type { SandboxMount } from '../../../core/files/sandbox-mount';
import type { PipelineResult } from '../../../core/errors/pipeline-result';
import { visitStatus } from '../../../core/errors/pipeline-result';
import { reportFailure } from '../../shared/visits/step-failure';
import { isHostOutage, isUsageLimit } from '../../../core/errors/swarmloop-error';
import { HOST_VISIT } from '../../shared/limits/model-host-unavailable';
import type { StepContext } from '../../step-core';
import { assertRoute } from '../../contract/returns';
import { routeToEnd } from '../../contract/route';
import type { Route } from '../../contract/step-contract';
import { agentFailure } from '../../shared/agent-start/agent-result';
import { designRulesOf, skillInstructionsFor } from '../../shared/git-work/project-rules';
import { appendImpact, mergeHandoff, textDocument, withImpact } from '../../shared/visits/handoff';
import { skillMessage } from '../../shared/prompts/skill-prompt';
import { agentPeaks, visitKillReason } from '../../shared/prompts/model-visit';
import { REPORT_CONTINUE, reportFollowUp } from '../code-review.prompts';
import { reportDocuments, reviewDocuments, summaryNote } from './record';
import type { Opinion } from './record';
import type { Exchange } from '../round/review-exchange';
import type { Requirement } from '../../../contract/documents/requirement-list';
import { requirementsSection } from '../../shared/planning/coverage-correction';
import type { Finished, ReviewDeps, Usage } from './reviewer';
import { ARTIFACTS, REVIEWS } from '../../contract/artifacts';
import { reviewReport } from '../../../agent-result/definitions/review-report';
import type { ReviewReportResult } from '../../../agent-result/definitions/review-report';
import { resultPromptFor } from '../../../agent-result/result-prompt';
import { storedReview } from '../../../agent-result/stored-review';
import { LABELS } from '../../shared/review-rounds/reviewer-labels';
import { ResultInvalid } from '../../shared/questions/answer-errors';
import { StartRefused } from '../../shared/agent-start/start-refused';
import { StepStopped } from '../../../agent/run/step-stopped';
import { answerErrorsDocument } from '../../shared/questions/stored-answer-errors';

/** The agent that wrote the report, as the code-review visit stores it, with the rows of its calls. */
export interface ReportCall extends EffortFields {
  runtime: string;
  model: string;
  killReason: string | null;
  callIds: number[];
}

export function usageOf(result: AgentRunResult): Usage {
  return { tokensIn: result.tokensIn, tokensOut: result.tokensOut, usd: result.usd, samples: result.samples };
}

export function reviewBrief(
  opinions: { kind: string; decision: 'ok' | 'return'; body: string }[],
  exchanges: ReadonlyMap<string, Exchange> = new Map(),
): string {
  return opinions
    .map((opinion) => {
      const name = LABELS[opinion.kind] ?? opinion.kind.slice(REVIEWS.prefix.length);
      const answer = exchanges.get(opinion.kind.slice(REVIEWS.prefix.length))?.answer?.trim();
      return [
        `## ${name}`,
        `decision: ${opinion.decision}`,
        '',
        opinion.body.trimEnd(),
        ...(answer ? ['', `Implement answered: ${answer}`] : []),
      ].join('\n');
    })
    .join('\n\n');
}

export async function writeReport(
  deps: ReviewDeps,
  opened: OpenedStep,
  key: string,
  env: SwarmloopEnv,
  opinions: Opinion[],
  mounts: SandboxMount[],
  requirements: string,
  implementation: string | null,
  impact: string | null,
  list: Requirement[] | null,
  continued: boolean,
  auto?: boolean,
  answerErrors?: string[],
  exchanges?: ReadonlyMap<string, Exchange>,
  pages?: string[],
): Promise<
  | { documents: DocumentDraft[]; call: ReportCall; usage: Usage; startId?: string }
  | { error: string; call: ReportCall | null; usage: Usage; documents: DocumentDraft[]; startId?: string }
> {
  const names = mounts.map((mount) => basename(mount.hostPath));
  const brief = reviewBrief(opinions, exchanges);
  const design = await designRulesOf(mounts, pages);
  const sections = withImpact(
    [
      ...(implementation?.trim() ? [{ heading: 'Implementation', body: implementation }] : []),
      { heading: 'Reviews', body: brief },
      ...(list ? [requirementsSection(list)] : []),
    ],
    impact,
  );
  // The report never resumes a chat, so every prompt of it gets the full result text.
  const full = [
    skillMessage('code-review/report', requirements, names, sections, mounts),
    resultPromptFor(reviewReport, null),
  ].join('\n\n');
  const view = await deps.runSettings.of(opened.run);
  const asked = agentFor(env, view.run, 'code-review-report');
  const prompt = continued
    ? appendImpact(reportFollowUp(brief, implementation, list ? requirementsSection(list) : null), impact)
    : full;
  const empty: Usage = { tokensIn: 0, tokensOut: 0, usd: 0, samples: [] };
  let startId: string | undefined;
  try {
    const { by, level, round: admittedRound } = deps.start;
    const input = { visitOf: 'code-review' as const, prompt: deps.start.prompt, texts: [brief] };
    const result = await deps.door.outside(
      {
        step: 'code-review-report',
        by,
        level,
        input,
        admitted: async (id) => {
          startId = id;
          await deps.statuses?.admit(opened.run, 'code-review-report');
        },
        round: admittedRound,
      },
      {
        root: deps.root,
        run: view.run,
        language: view.language,
        key,
        step: 'code-review-report',
        mode: 'ask',
        tools: 'read',
        ...asked,
        timeLimitMs: env.CODE_REVIEW_TIMEOUT_MS,
        prompt,
        failover: true,
        brief: full,
        briefFor: () => full,
        instructionsFor: skillInstructionsFor('code-review/report', names, mounts, design),
        workspace: mounts[0]?.containerPath ?? '/work',
        mounts,
        auto,
        resume: false,
        continuePrompt: REPORT_CONTINUE,
        result: reviewReport,
        answerErrors,
      },
    );
    const { runtime, model, ...effort } = result.agent ?? asked;
    const call: ReportCall = {
      runtime,
      model,
      ...effortFields(effort),
      killReason: result.killReason,
      callIds: result.callIds ?? [],
    };
    const spent = usageOf(result);
    const failure = agentFailure(result, 'code-review', 'ask');
    if (failure) {
      return { error: failure, call, usage: spent, documents: [], startId };
    }
    if (!result.resultValue) {
      return { error: 'code-review report is empty', call, usage: spent, documents: [], startId };
    }
    const parts = result.resultValue as ReviewReportResult;
    const round = opinions.map((opinion) => ({
      name: opinion.kind.slice(REVIEWS.prefix.length),
      result: opinion.result,
    }));
    const text = await deps.runReport.renderParts(opened.run, parts, round);
    return { documents: reportDocuments(text, parts), call, usage: spent, startId };
  } catch (error) {
    if (isUsageLimit(error) || isHostOutage(error) || error instanceof StartRefused || error instanceof StepStopped) {
      throw error;
    }
    const message = reportFailure('code-review', error).message;
    return {
      error: message,
      call: null,
      usage: empty,
      documents: error instanceof ResultInvalid ? [answerErrorsDocument(error.errors)] : [],
      startId,
    };
  }
}

/**
 * The word a reviewer's visit ends with: a return decision is returned, whether it asked or not; an ask without a return
 * is waiting; an ok decision is done. An outage and a failure keep their words.
 */
function angleStatus(item: Finished): string {
  if (item.outage) return HOST_VISIT.status;
  if (item.error) return 'failed';
  if (item.parsed?.decision === 'return') return 'returned';
  if (item.asked) return 'waiting';
  return item.parsed ? 'done' : 'failed';
}

/** One reviewer visit, with its own chart and calls, the same shape as any other step. */
export async function recordAngle(deps: ReviewDeps, opened: OpenedStep, item: Finished): Promise<void> {
  const result = item.result;
  if (!result) {
    return;
  }
  const parsed = item.parsed;
  const status = angleStatus(item);
  const broken = item.error !== undefined && !item.outage;
  const step = `code-review-${item.reviewer.name}`;
  const stat = await deps.visits.finishVisit(opened.run, {
    step,
    runtime: item.runtime,
    model: item.model,
    ...effortFields(item),
    mode: 'ask',
    startedAt: result.startedAt,
    finishedAt: result.finishedAt,
    durationMs: result.durationMs,
    status,
    exitCode: broken ? 1 : 0,
    killReason: item.outage ? HOST_VISIT.killReason : result.killReason ? visitKillReason(result.killReason) : null,
    tokensIn: result.tokensIn,
    tokensOut: result.tokensOut,
    usd: result.usd,
    samples: result.samples,
    ...agentPeaks(opened, step, result),
    callIds: result.callIds,
    document: null,
    documents: [
      ...(parsed ? reviewDocuments(parsed) : []),
      ...(broken ? [{ kind: ARTIFACTS.error.kind, fileName: '', body: `${item.error}\n` }] : []),
      ...(item.answerErrors ? [answerErrorsDocument(item.answerErrors)] : []),
    ],
    resumed: result.resumed,
  });
  if (item.startId) await deps.door.linkVisit(item.startId, stat.id);
}

/** Adds each opinion's handoff summary to the handoff record, in the order given. */
export async function noteHandoff(
  documents: DocumentRepository,
  key: string,
  opinions: Opinion[],
  drafts: DocumentDraft[],
): Promise<DocumentDraft[]> {
  if (opinions.length === 0) {
    return drafts;
  }
  let text = (await documents.latestBody(key, ARTIFACTS.handoff.kind)) ?? '';
  for (const opinion of opinions) {
    const step = opinion.kind.slice(REVIEWS.prefix.length);
    text = mergeHandoff(text, step, summaryNote(opinion.result));
  }
  return [...drafts, textDocument(ARTIFACTS.handoff.kind, text)];
}

export function failed(message: string): Route {
  return { to: 'fail', error: { code: 'code-review', message } };
}

/** Closes the code-review visit with its documents, report call and usage. */
export function closeReview(
  ctx: StepContext,
  route: Route,
  line: string,
  documents: DocumentDraft[],
  call: ReportCall | null,
  usage: Usage = { tokensIn: 0, tokensOut: 0, usd: 0, samples: [] },
): Promise<PipelineResult> {
  const { opened } = ctx;
  assertRoute('code-review', route);
  const { outcome, exitCode, moveTo } = routeToEnd(route);
  const decisions = documents
    .filter((document) => REVIEWS.matches(document.kind))
    .map((document) => {
      const name = document.kind.slice(REVIEWS.prefix.length);
      return `${name}: ${storedReview(name, documents)?.decision ?? 'none'}`;
    });
  return ctx.end({
    outcome,
    ...(decisions.length > 0 ? { facts: { details: decisions } } : {}),
    exitCode,
    line,
    moveTo,
    ...(route.to === 'wait' ? { code: route.code, limit: route.limit, retryAt: route.retryAt } : {}),
    ...(route.to === 'fail' ? { code: route.code } : {}),
    visit: {
      step: 'code-review',
      runtime: call?.runtime ?? null,
      model: call?.model ?? null,
      ...effortFields(call ?? {}),
      mode: 'ask',
      startedAt: opened.startedAt,
      finishedAt: ctx.clock.iso(),
      durationMs: ctx.clock.now() - opened.started,
      status: visitStatus(outcome),
      exitCode,
      killReason: call?.killReason ?? null,
      tokensIn: usage.tokensIn,
      tokensOut: usage.tokensOut,
      usd: usage.usd,
      samples: usage.samples,
      callIds: call?.callIds,
      document: null,
      documents,
      resumed: false,
    },
  });
}
