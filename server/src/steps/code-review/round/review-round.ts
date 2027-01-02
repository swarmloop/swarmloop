import { agentFor } from '../../../config/agents/agents';
import { basename } from 'path';
import type { SwarmloopEnv } from '../../../config/env/env';
import type { EventRepository } from '../../../history/documents/event.repository';
import type { DocumentDraft } from '../../../history/visits/visit';
import type { PipelineResult } from '../../../core/errors/pipeline-result';
import type { OpenedStep } from '../../step-run';
import type { RunEntity } from '../../../history/entities';
import type { SettingsView } from '../../../history/accounts/run-settings';
import type { SandboxMount } from '../../../core/files/sandbox-mount';
import type { StepContext } from '../../step-core';
import type { Route } from '../../contract/step-contract';
import { withReturnNotes } from '../../implement/state/record';
import {
  issueOf,
  returnNotes,
  textDocument,
  withContract,
  withHandoff,
  withImpact,
  withMechanisms,
  withSubtasks,
} from '../../shared/visits/handoff';
import { reviewAnswerDefinition, reviewDefinition } from '../../../agent-result/definitions/review';
import { resultPromptFor } from '../../../agent-result/result-prompt';
import { skillMessage } from '../../shared/prompts/skill-prompt';
import { REVIEW_DIFF_READ } from '../input/review-diff';
import { IMAGE_READS } from '../input/review-images';
import type { Requirement } from '../../../contract/documents/requirement-list';
import { settled, type Subtask } from '../../../contract/steps/subtask';
import type { Issue } from '../../contract/step-contract';
import type { KeepLine } from '../../shared/prompts/keep-lines';
import {
  SUBTASK_PROOF_CHECK,
  conflictResolutionSection,
  exchangeSection,
  outsideSection,
} from '../code-review.prompts';
import { requirementsSection } from '../../shared/planning/coverage-correction';
import { opinionSummary } from './result';
import { reviewDocuments } from '../report/record';
import type { Opinion } from '../report/record';
import type { Exchange } from './review-exchange';
import { fixNotes, withKeep } from '../input/review-input';
import { planChangesOf, type PlanChangesSection } from '../../shared/planning/plan-changes';
import { requirementsCheck } from '../input/requirements-check';
import { readContract } from '../../shared/planning/contract-items';
import { closeReview, recordAngle, type ReportCall } from '../report/review-report';
import type { Finished, Reviewer, ReviewDeps, Usage } from '../report/reviewer';
import { designRulesOf, skillInstructionsFor, type DesignRules } from '../../shared/git-work/project-rules';
import { REVIEWERS, runJob } from '../report/reviewer';
import { mayAsk } from '../../implement/asking/question';
import { ARTIFACTS, REVIEWS } from '../../contract/artifacts';

interface RoundInput {
  opened: OpenedStep;
  /** The person's settings and the run as this round's launches see them. */
  view: SettingsView<RunEntity>;
  key: string;
  env: SwarmloopEnv;
  pending: Reviewer[];
  requirements: string;
  notes: string | null;
  mounts: SandboxMount[];
  handoff: string | null;
  /** The names of the pages the brief asked to check; the design rules go to the reviewers only with one. */
  pages: string[];
  returned: string | null;
  diff: { heading: string; body: string; files: string[] };
  /** What the requirements reviewer is shown of the screens, or null when the round has no screenshots. */
  images: { heading: string; body: string } | null;
  /** The plan as a resumed chat gets it; `coveredPlan` is the one a first prompt gets, with each item's covers. */
  plan: string;
  coveredPlan: string;
  list: Requirement[] | null;
  impact: string | null;
  mechanisms: string | null;
  contract: string | null;
  /** What the starter of a subtask holds as it is now: the task map, the contract, the requirement ids. Empty for a run that is not a subtask. */
  starter: string;
  subtasks: Subtask[] | null;
  keep: KeepLine[] | null;
  /** The files the change touches outside the task's own files or its plan; the prompt lists them. */
  outside: string[];
  /** The findings the run's planner ruled out, which every reviewer prompt lists as decided. */
  decided: { heading: string; body: string }[];
  /** True while an epic's resolution of its own rebase conflict is being judged. */
  round?: boolean;
  auto: boolean | undefined;
  fresh: boolean;
  retry: boolean;
  exchanges: Map<string, Exchange>;
}

/**
 * Runs every pending angle together. The visits are stored one write after the other in reviewer order, each as soon as
 * its angle and the angles before it have finished, so the run's view reads a decision from the stored review while the
 * later angles still run. Returns once every angle has ended and every visit is stored.
 */
export async function runRound(deps: ReviewDeps, input: RoundInput): Promise<Finished[]> {
  const documents = await deps.documents.listDocuments(input.opened.run.id);
  const changes = planChangesOf(documents);
  const may = await mayAsk(input.view.run, deps.chat, {
    root: deps.root,
    env: input.env,
    steps: deps.door.agentSteps,
  });
  const design = await designRulesOf(input.mounts, input.pages);
  await deps.door.keepNeeds(
    input.pending.map((reviewer) => ({ run: input.opened.run, step: `code-review-${reviewer.name}` })),
  );
  const jobs = input.pending.map((reviewer) => reviewJob(reviewer, input, changes, may, design));
  const fix = fixNotes(documents, input.handoff);
  const running = jobs.map((job) =>
    runJob(
      deps,
      input.opened,
      input.key,
      input.env,
      job,
      fix,
      changes ? `${input.plan}\n\n${changes.heading}:\n${changes.body}` : input.plan,
      input.returned,
      input.auto,
      input.fresh,
      input.retry,
    ),
  );
  let recording = Promise.resolve();
  for (const angle of running) {
    recording = recording.then(async () => recordAngle(deps, input.opened, await angle));
  }
  const [finished, stored] = await Promise.allSettled([Promise.all(running), recording]);
  if (finished.status === 'rejected') {
    throw finished.reason;
  }
  if (stored.status === 'rejected') {
    throw stored.reason;
  }
  return finished.value;
}

/** Sorts the round's opinions into reviewer order and drafts the documents they are stored with. */
export function tallyRound(
  kept: Opinion[],
  recovered: DocumentDraft[],
  finished: Finished[],
): { reportContinued: boolean; opinions: Opinion[]; stored: DocumentDraft[]; errors: string[] } {
  const reportContinued = finished.some((item) => Boolean(item.result?.chatId));
  const fresh = finished.flatMap((item) => (item.parsed ? [item.parsed] : []));
  const stored = [...recovered, ...fresh.flatMap(reviewDocuments)];
  const opinions = ordered([...kept, ...fresh]);
  const errors = finished.flatMap((item) => (item.error ? [item.error] : []));
  return { reportContinued, opinions, stored, errors };
}

function ordered(opinions: Opinion[]): Opinion[] {
  return REVIEWERS.flatMap((reviewer) => opinions.filter((item) => item.kind === reviewer.kind));
}

export function reportDue(kept: Opinion[], pending: Reviewer[]): boolean {
  const covered = new Set([...kept.map((item) => item.kind), ...pending.map((item) => item.kind)]);
  return REVIEWERS.every((reviewer) => covered.has(reviewer.kind));
}

/** Done when nothing returned or the step is third-party. Otherwise the step goes back to implement. */
export async function routeReview(
  events: EventRepository,
  ctx: StepContext,
  opinions: Opinion[],
  documents: DocumentDraft[],
  call: ReportCall | null,
  thirdParty: boolean,
  usage: Usage,
  pass: Route = { to: 'next' },
): Promise<PipelineResult> {
  const { opened } = ctx;
  const summary = opinionSummary(opinions);
  const line = `${opened.startedAt} code-review waiting\n${summary}`;
  const returning = opinions.filter((item) => item.decision === 'return');
  if (returning.length === 0 || thirdParty) {
    return closeReview(ctx, pass, `${opened.startedAt} code-review done\n${summary}`, documents, call, usage);
  }
  const issues = returning.map((item) => {
    const source = item.kind.slice(REVIEWS.prefix.length);
    return issueOf(source, `${source} returned the change`, item.body);
  });
  return returnToImplement(events, ctx, {
    issues,
    kinds: returning.map((item) => item.kind),
    line,
    documents,
    call,
    usage,
  });
}

/** What a round that goes back to implement carries: its issues, who returned, and what the visit stores. */
interface ReturnToImplement {
  issues: Issue[];
  /** The reviews that returned, named in the loop record. */
  kinds: string[];
  line: string;
  documents: DocumentDraft[];
  call: ReportCall | null;
  usage?: Usage;
}

/** Counts the return against the loop limit and closes the review as a return to implement with its issues. */
export async function returnToImplement(
  events: EventRepository,
  ctx: StepContext,
  back: ReturnToImplement,
): Promise<PipelineResult> {
  const { opened } = ctx;
  const { issues, kinds, line, documents, call, usage } = back;
  opened.run.attemptsReview += 1;
  await events.recordLoop(opened.run, 'review', opened.run.attemptsReview, kinds.join(','));
  const listed = textDocument(ARTIFACTS.issues.kind, ARTIFACTS.issues.format(issues));
  return closeReview(
    ctx,
    { to: 'return', step: 'implement', issues },
    line,
    [...documents, returnNotes(issues), listed],
    call,
    usage,
  );
}

/** `asks` is true when the reviewer may ask the planner a question: the run has a planner of its own. */
function reviewJob(
  reviewer: Reviewer,
  input: RoundInput,
  changes: PlanChangesSection | null,
  asks: boolean,
  design: (DesignRules | null)[],
) {
  const names = input.mounts.map((mount) => basename(mount.hostPath));
  const notesSection = input.notes?.trim() ? [{ heading: 'Implementation', body: input.notes }] : [];
  const listSection = input.list ? [requirementsSection(input.list)] : [];
  const planSection = input.coveredPlan.trim() ? [{ heading: 'Plan', body: input.coveredPlan }] : [];
  const starterSection = input.starter.trim() ? [{ heading: 'Parent run', body: input.starter.trim() }] : [];
  const listed = withSubtasks(
    withContract(
      withMechanisms(
        withImpact(
          withHandoff(
            withReturnNotes(
              [
                { heading: input.diff.heading, body: input.diff.body },
                ...notesSection,
                ...listSection,
                ...planSection,
                ...(changes ? [changes] : []),
                ...outsideSection(input.outside),
                ...input.decided,
                ...starterSection,
              ],
              input.returned,
            ),
            input.handoff,
          ),
          input.impact,
        ),
        input.mechanisms,
      ),
      input.contract,
    ),
    input.subtasks,
    reviewer.name === 'requirements' ? SUBTASK_PROOF_CHECK : undefined,
  );
  const resolution = input.round
    ? [conflictResolutionSection((input.subtasks ?? []).filter((task) => !settled(task)))]
    : [];
  const withRound = [...listed, ...resolution];
  const looks = reviewer.name === 'requirements' ? input.images : null;
  const withImages = looks ? [...withRound, looks] : withRound;
  const kept = reviewer.name === 'behavior' ? withKeep(withImages, input.keep) : withImages;
  const exchange = input.exchanges.get(reviewer.name);
  const answered = exchange ? exchangeSection(exchange.finding, exchange.answer) : null;
  const exchanged = answered ? [...kept, answered] : kept;
  // The first prompt of a reviewer's chat carries the whole result text; a resumed chat gets one line in `runJob`.
  const skill = `code-review/${reviewer.name}`;
  const render = { screens: looks !== null };
  const promptFor = (): string =>
    [
      skillMessage(skill, input.requirements, names, exchanged, input.mounts, {
        ...render,
        reads: looks ? [REVIEW_DIFF_READ, ...IMAGE_READS] : [REVIEW_DIFF_READ],
      }),
      resultPromptFor(answered ? reviewAnswerDefinition(reviewer.name) : reviewDefinition(reviewer.name), null),
    ].join('\n\n');
  const agent = agentFor(input.env, input.view.run, 'code-review');
  const itemIds = input.contract
    ? readContract(input.contract)
        .items.map((item) => item.id)
        .filter(Boolean)
    : [];
  const check = input.list && reviewer.name === 'requirements' ? requirementsCheck(input.list, itemIds) : undefined;
  return {
    reviewer,
    ...agent,
    prompt: promptFor(),
    promptFor,
    instructionsFor: skillInstructionsFor(skill, names, input.mounts, design, render),
    mounts: input.mounts,
    exchange: answered,
    outside: input.outside,
    check,
    mayAsk: asks,
    decided: input.decided,
    settings: input.view,
  };
}
