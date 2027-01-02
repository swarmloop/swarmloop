import { effortFields } from '../../../contract/steps/effort';
import type { EffortFields } from '../../../contract/steps/effort';
import type { Agent } from '../../../config/agents/agents';
import type { SwarmloopEnv } from '../../../config/env/env';
import type { DocumentRepository } from '../../../history/documents/document.repository';
import type { PlanChatStore } from '../../../history/backlog/plan-chat.store';
import type { VisitRepository } from '../../../history/visits/visit.repository';
import type { SampleDraft } from '../../../history/visits/visit';
import type { LaunchResult } from '../../shared/visits/result-exchange';
import { resumableChat } from '../../../agent/run/session';
import type { OpenedStep } from '../../step-run';
import type { RunEntity } from '../../../history/entities';
import type { RunSettings, SettingsView } from '../../../history/accounts/run-settings';
import type { RuntimeName } from '../../../integrations/agent-runtime/runtime-name';
import type { SandboxMount } from '../../../core/files/sandbox-mount';
import { reportFailure } from '../../shared/visits/step-failure';
import type { HostUnavailable, RuntimeLimit } from '../../../core/errors/swarmloop-error';
import { isHostOutage, isUsageLimit, SwarmloopError } from '../../../core/errors/swarmloop-error';
import { isModelOutage } from '../../shared/limits/model-host-unavailable';
import { reviewContinue, reviewResume } from '../code-review.prompts';
import type { AgentDoor } from '../../shared/agent-start/agent-door';
import { StartRefused } from '../../shared/agent-start/start-refused';
import { StepStopped } from '../../../agent/run/step-stopped';
import type { StartBy } from '../../../core/errors/pipeline-result';
import { ResultInvalid } from '../../shared/questions/answer-errors';
import { agentFailure, refusedWrite, withRefusal } from '../../shared/agent-start/agent-result';
import { opinionOf } from './record';
import type { Opinion } from './record';
import { reviewAnswerDefinition, reviewDefinition } from '../../../agent-result/definitions/review';
import type { ReviewResult } from '../../../agent-result/definitions/review';
import { CODE_REVIEWERS } from '../../../contract/steps/steps';
import { REVIEWS } from '../../contract/artifacts';
import type { RunReport } from '../../shared/reports/run-report';
import { storedAnswerErrors } from '../../shared/questions/stored-answer-errors';
import type { StarterBriefing } from '../../shared/starters/starter-briefing';
import type { StepStatuses } from '../../../history/step-status';

export interface Reviewer {
  name: string;
  kind: string;
}

export interface Finished extends EffortFields {
  reviewer: Reviewer;
  runtime: RuntimeName;
  model: string;
  result: LaunchResult | null;
  parsed?: Opinion;
  error?: string;
  answerErrors?: string[];
  /** The reviewer's launch ended on a provider limit and no agent of the role was left. */
  limit?: RuntimeLimit;
  /** The reviewer's launch ended because its model host did not answer: the review waits for the next try. */
  outage?: HostUnavailable;
  /** The reviewer's question to the planner. Its decision, when it gave one, stays in `parsed`. */
  asked?: string;
  /** The id of the start the door admitted for this launch, also when the launch then threw. */
  startId?: string;
  /** The door refused this reviewer's start, or a person's Stop held it: the round ends on it once the others are recorded. */
  refused?: StartRefused | StepStopped;
}

/** One reviewer launch. `briefFor` is the full prompt for another runtime, whatever `prompt` is. */
interface ReviewLaunch extends EffortFields {
  reviewer: Reviewer;
  runtime: RuntimeName;
  model: string;
  /** The readers of the reviewer's use, when `READ_ROLES` names it. */
  helpers?: readonly Agent[];
  prompt: string;
  mounts: SandboxMount[];
  briefFor: (runtime: RuntimeName) => string;
  /** The reviewer's skill and the project's rules for a runtime: its instructions on every launch. */
  instructionsFor: (runtime: RuntimeName) => string;
  /** The reviewer saw implement's answer to its last finding, so its result carries a `reason`. */
  answering: boolean;
  answerErrors?: string[];
  /** The server's check of the answer, made before it is accepted. */
  check?: (value: unknown) => string[];
  /** The reviewer may ask the planner: the run has a planner of its own. */
  mayAsk: boolean;
  /** The findings the run's planner ruled out, which the continue prompts list as decided. */
  decided: { heading: string; body: string }[];
  /** The person's settings and the run as this round's launches see them. */
  settings: SettingsView<RunEntity>;
}

export interface Usage {
  tokensIn: number;
  tokensOut: number;
  usd: number;
  samples: SampleDraft[];
}

export interface ReviewDeps {
  documents: DocumentRepository;
  visits: VisitRepository;
  root: string;
  door: AgentDoor;
  /** How the code-review visit was started, which every reviewer and the report start as; `round` once the door admitted the round. */
  start: { by: StartBy; level: number | null; prompt: string; round?: boolean };
  runReport: RunReport;
  chat?: PlanChatStore;
  /** What a subtask's chats are told of their starter; one instance, so its record writes go one after another. */
  briefing?: StarterBriefing;
  /** Writes the status of each reviewer and of the report as they are admitted and launched. */
  statuses?: StepStatuses;
  /** What a launch to come uses for the run: read once for a round's reviewers, again for its report. */
  runSettings: RunSettings;
}

export const REVIEWERS: Reviewer[] = [...CODE_REVIEWERS.map((name) => ({ name, kind: REVIEWS.of(name) }))];

type RoundJob = Omit<ReviewLaunch, 'briefFor' | 'answering'> & {
  promptFor: (runtime: RuntimeName) => string;
  exchange: { heading: string; body: string } | null;
  /** The files the change touches outside the plan, which a later round shows as the first one does. */
  outside: string[];
};

/** What a resumed reviewer chat is sent: a continue after an interruption, or the new round. */
function resumedPrompt(
  job: RoundJob,
  round: {
    fix: { implement: string; reviewed: string };
    plan: string;
    returned: string | null;
    retry: boolean;
    received: string | null;
    /** The chat's stored session ended its last launch: that launch was not the interrupted round's. */
    completed: boolean;
  },
): string {
  const { fix, plan, returned, retry, received, completed } = round;
  const name = job.reviewer.name;
  if (retry && !completed) return reviewContinue(name, received, job.decided);
  return reviewResume(
    name,
    fix.implement,
    fix.reviewed,
    plan,
    returned,
    received,
    job.exchange ?? undefined,
    job.outside,
    job.decided,
  );
}

export async function runJob(
  deps: ReviewDeps,
  opened: OpenedStep,
  key: string,
  env: SwarmloopEnv,
  job: RoundJob,
  fix: { implement: string; reviewed: string },
  plan: string,
  returned: string | null,
  auto: boolean | undefined,
  fresh: boolean,
  retry: boolean,
): Promise<Finished> {
  const step = `code-review-${job.reviewer.name}`;
  const session = await resumableChat(deps.door.agentSteps, deps.root, key, step, job.runtime);
  const full = fresh || !session?.chatId;
  const received = session?.resultName ?? null;
  const briefed = await deps.briefing?.prepare(opened.run, step, session?.chatId ?? null, { continued: !full });
  const resumed = full
    ? job.prompt
    : resumedPrompt(job, { fix, plan, returned, retry, received, completed: session?.completed === true });
  // A resumed chat is told only what its starter changed since its last prompt; a new chat has the whole state in its prompt.
  const chosen = full ? resumed : `${resumed}${briefed?.told ?? ''}`;
  const finished = await one(
    deps,
    opened,
    key,
    env,
    {
      reviewer: job.reviewer,
      runtime: job.runtime,
      model: job.model,
      ...effortFields(job),
      helpers: job.helpers,
      prompt: chosen,
      mounts: job.mounts,
      briefFor: job.promptFor,
      instructionsFor: job.instructionsFor,
      answering: job.exchange !== null,
      answerErrors: await storedAnswerErrors(deps, opened.run.id, step),
      check: job.check,
      settings: job.settings,
      mayAsk: job.mayAsk,
      decided: job.decided,
    },
    auto,
    fresh,
  );
  const chatId = finished.result?.chatId;
  if (briefed && chatId && !finished.error) await deps.briefing?.remember(opened.run, chatId, briefed);
  return finished;
}

async function one(
  deps: ReviewDeps,
  opened: OpenedStep,
  key: string,
  env: SwarmloopEnv,
  job: ReviewLaunch,
  auto?: boolean,
  fresh = false,
): Promise<Finished> {
  let refused: string | null = null;
  let startId: string | undefined;
  try {
    const result = await launchReview(deps, opened, key, env, job, auto, fresh, (id) => (startId = id));
    // A reviewer that took over from a limited agent is recorded and priced as the agent that ran.
    const agent = result.agent ?? job;
    const ran = {
      reviewer: job.reviewer,
      runtime: agent.runtime,
      model: agent.model,
      ...effortFields(agent),
      startId,
    };
    refused = refusedWrite(result.output);
    const failure = agentFailure(result, 'code-review', 'ask');
    if (failure) {
      return { ...ran, result, error: failure };
    }
    if (!result.resultValue) {
      throw new SwarmloopError('decision is missing');
    }
    const value = result.resultValue as ReviewResult;
    if (job.mayAsk && value.question?.trim()) {
      return { ...ran, result, asked: value.question, parsed: opinionOf(job.reviewer.kind, value) };
    }
    return { ...ran, result, parsed: opinionOf(job.reviewer.kind, value) };
  } catch (error) {
    if (error instanceof ResultInvalid) {
      refused = refusedWrite(error.output);
    }
    const message = withRefusal(reportFailure('code-review', error).message, refused);
    return {
      reviewer: job.reviewer,
      runtime: job.runtime,
      model: job.model,
      ...effortFields(job),
      result: error instanceof ResultInvalid || isModelOutage(error) ? (error.result ?? null) : null,
      error: message,
      ...(error instanceof ResultInvalid ? { answerErrors: error.errors } : {}),
      ...(isUsageLimit(error) ? { limit: error } : {}),
      ...(isHostOutage(error) ? { outage: error } : {}),
      ...(error instanceof StartRefused || error instanceof StepStopped ? { refused: error } : {}),
      startId,
    };
  }
}

async function launchReview(
  deps: ReviewDeps,
  opened: OpenedStep,
  key: string,
  env: SwarmloopEnv,
  job: ReviewLaunch,
  auto?: boolean,
  fresh = false,
  admitted?: (startId: string) => void,
): Promise<LaunchResult> {
  const step = `code-review-${job.reviewer.name}`;
  const { by, level, prompt, round } = deps.start;
  const input = { visitOf: 'code-review' as const, prompt, texts: [job.reviewer.name] };
  const onAdmit = async (startId: string): Promise<void> => {
    admitted?.(startId);
    await deps.statuses?.admit(opened.run, step);
  };
  return deps.door.outside(
    { step, by, level, input, admitted: onAdmit, round },
    {
      root: deps.root,
      run: job.settings.run,
      language: job.settings.language,
      key,
      step,
      mode: 'ask',
      tools: 'read',
      runtime: job.runtime,
      model: job.model,
      ...effortFields(job),
      helpers: job.helpers,
      timeLimitMs: env.CODE_REVIEW_TIMEOUT_MS,
      prompt: job.prompt,
      continuePrompt: reviewContinue(job.reviewer.name, undefined, job.decided),
      workspace: job.mounts[0]?.containerPath ?? '/work',
      mounts: job.mounts,
      auto,
      resume: fresh ? false : undefined,
      failover: true,
      brief: job.briefFor(job.runtime),
      // A resumed chat the CLI no longer has starts again from the whole prompt, with the whole result text.
      freshPrompt: job.briefFor(job.runtime),
      briefFor: job.briefFor,
      instructionsFor: job.instructionsFor,
      result: job.answering ? reviewAnswerDefinition(job.reviewer.name) : reviewDefinition(job.reviewer.name),
      answerErrors: job.answerErrors,
      check: job.check,
    },
  );
}
