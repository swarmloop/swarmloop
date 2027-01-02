import type { FlowView, RunSummary } from '@contract/api';
import type { ConversationView, PlanRevision } from '@contract/backlog/plan-chat';
import { requirementsView } from '@contract/documents/requirements-view';
import type { RunBriefView } from '@contract/views/run-brief';
import type { RunFilesView } from '@contract/documents/run-files';
import { actionsFor } from '@contract/commands/run-actions';
import { PHASE_STEPS, PHASES, STEPS } from '@contract/steps/steps';
import { flowView, runFilesView } from './fixtures';
import { mergedRun, workingRun } from './overview-fixtures';
import { FAILED_LEFT_OUT, FAILED_LINE, FAILED_RUN_KEY } from './failed-run';
import { reportFiles, reportView } from './report-fixture';

/** The key of the run the fixture API answers. */
export const RUN_KEY = 'run-working';

/** The keys of the runs the Done tab lists besides the merged one: enough rows for the run list to scroll. */
export const LISTED_RUN_KEYS = Array.from(
  { length: 18 },
  (_, index) => `run-listed-${String(index + 1).padStart(2, '0')}`,
);

/** A run of the Done list: it ended three hours after the one before it, so the table has several days, in a backlog with a milestone. */
export function listedRun(key: string, index: number): RunSummary {
  const endedAt = new Date(Date.UTC(2026, 0, 1, 12) - index * 3 * 3_600_000).toISOString();
  return mergedRun(key, { endedAt, backlog: { name: 'swarmloop', milestone: 3 } });
}

/** The keys of the working runs listed besides the two active ones: enough rows for the left column to scroll. */
export const ACTIVE_RUN_KEYS = Array.from(
  { length: 18 },
  (_, index) => `run-active-${String(index + 1).padStart(2, '0')}`,
);

/** One state of the run page: its title, the step the run waits at, its stored reason and the sentence the page reads. */
interface StateRun {
  title: string;
  step: string;
  code: string;
  on: 'planner' | 'outside' | 'person' | 'run';
  /** The attempts of the step the run waits at: the status line and the attempt selector count them. */
  attempts: number;
  message: string;
  sentence: string;
  retryAt?: string;
  /** The run ended failed: it carries its line and what the line leaves out, and no log. */
  failure?: { line: string; leftOut: number };
}

/** The runs the browser check opens for the states of the run page, by key. */
const STATE_RUNS: Record<string, StateRun> = {
  'run-waits-for-task': {
    title: 'Prove the query budget of the run page',
    step: 'implement',
    code: 'SUBTASK_WAITING',
    on: 'run',
    attempts: 4,
    message: 'waiting for query-budget-split (the split of query-budget.ts into one file per operation)',
    sentence:
      'Waiting for query-budget-split (the split of query-budget.ts into one file per operation). It goes on by itself once that task merges.',
  },
  'run-waits-for-planner': {
    title: 'Prove the query budget of the run page',
    step: 'implement',
    code: 'ASKS_PLANNER',
    on: 'planner',
    attempts: 4,
    message: 'Waiting for the epic planner to answer its question.',
    sentence: "Waiting for the epic's planner to answer its question. It goes on by itself once the planner answers.",
  },
  'run-host-retry': {
    title: 'Record the legacy API access matrix: every role against every route',
    step: 'pipeline',
    code: 'HOST_UNAVAILABLE',
    on: 'outside',
    attempts: 2,
    message: 'A host did not answer.',
    sentence: 'A host did not answer. The step is tried again by itself at 15:45. Resume tries now.',
    retryAt: '2026-01-01T15:45:00.000Z',
  },
  [FAILED_RUN_KEY]: {
    title: 'Prove the query budget of the run page',
    step: 'pipeline',
    code: 'STEP_FAILED',
    on: 'planner',
    attempts: 2,
    message: FAILED_LINE,
    sentence:
      'The step failed. Its planner has the run, so you need do nothing unless it passes the run on to you. Resume in the step menu tries the step again.',
    failure: { line: FAILED_LINE, leftOut: FAILED_LEFT_OUT },
  },
  'run-question-for-you': {
    title: 'Split the legacy admin into one page per role',
    step: 'plan',
    code: 'NEEDS_ANSWERS',
    on: 'person',
    attempts: 1,
    message: 'Waiting for your answers',
    sentence: 'Answer the open questions before the run continues.',
  },
  'run-stop-needs-resume': {
    title: 'Record the legacy API: authentication, sessions and tokens',
    step: 'pipeline',
    code: 'PASSED_ON',
    on: 'person',
    attempts: 3,
    message:
      "The CI runner cannot reach the package registry, so every job fails before its tests start. Check the runner's network settings, then press Resume.",
    sentence:
      'The planner passed this run on to you. Its reason is below; once the cause is fixed, Resume tries the step again.',
  },
};

/** The keys of the runs of the states of the run page. */
export const STATE_RUN_KEYS = Object.keys(STATE_RUNS);

/** The attempts of the step a state run waits at, by the run's key. */
export function stateAttempts(key: string): number {
  return STATE_RUNS[key]?.attempts ?? 1;
}

/** The run of a state: the same flow with the step it waits at current and its reason stored. */
export function stateRunFlow(key: string, run: StateRun): FlowView {
  const flow = runFlow(RUN_KEY);
  const state = run.failure ? 'failed' : 'waiting';
  const stateReason = {
    code: run.code,
    message: run.message,
    on: run.on,
    ...(run.retryAt ? { retryAt: run.retryAt } : {}),
  };
  return {
    ...flow,
    key,
    name: run.title,
    title: run.title,
    status: state,
    state,
    stateReason,
    ...(run.failure ? { failure: run.failure, reason: null } : {}),
    actions: actionsFor(state, run.code, {}),
    currentStep: run.step,
    sentence: run.sentence,
    returns: [],
    phases: flow.phases.map((phase) => ({
      ...phase,
      steps: phase.steps.map((step) => ({
        ...step,
        current: step.name === run.step,
        status: step.name === run.step ? state : step.status === 'running' ? 'done' : step.status,
        attempts: step.name === run.step ? run.attempts : step.attempts,
      })),
    })),
  };
}

/** The conversation of the run: the plan chat the page and the conversation read both answer. */
export function runConversation(): ConversationView {
  return {
    composer: 'plan',
    replying: false,
    entries: [
      {
        key: 'message-1',
        role: 'person',
        author: 'fixture',
        text: 'Please check the run page after the change.',
        at: '2026-01-01T11:00:00.000Z',
        state: 'taken',
      },
      {
        key: 'reply-1',
        role: 'planner',
        text: 'The plan is ready and implement is working on it.',
        at: '2026-01-01T11:01:00.000Z',
        state: 'taken',
      },
      {
        key: 'ask-implement-attempt-5',
        role: 'planner',
        from: 'implement',
        kind: 'question',
        text: 'This visit asked the planner which of two endpoints the task means, and stopped until the answer came.',
        at: '2026-01-01T10:12:00.000Z',
        state: 'taken',
      },
    ],
    revisions: [],
    questions: [],
  };
}

/** The steps the board draws with other counts than one visit, and the code review that went back four times. */
const BOARD: Record<string, { status: string; attempts: number }> = {
  plan: { status: 'done', attempts: 9 },
  implement: { status: 'running', attempts: 6 },
  'implement-improve': { status: 'done', attempts: 4 },
  checks: { status: 'done', attempts: 4 },
  'code-review': { status: 'returned', attempts: 4 },
};

/** The run of the Overview's working row, with every step of the flow: those before implement are done. */
export function runFlow(key: string = RUN_KEY): FlowView {
  const stateRun = STATE_RUNS[key];
  if (stateRun) return stateRunFlow(key, stateRun);
  const summary = workingRun(key);
  const current = STEPS.indexOf('implement');
  const statusOf = (name: string): string => {
    const index = STEPS.findIndex((step) => step === name);
    return index < current ? 'done' : index === current ? 'running' : 'waiting';
  };
  return flowView({
    ...summary,
    epic: summary.epic && { ...summary.epic, workedMs: 4 * 3_600_000 },
    eta: { leftMs: 5 * 3_600_000 + 45 * 60_000, doneAt: '2026-01-01T17:45:00.000Z' },
    files: runFiles(),
    sentence: `Title of ${key} is running.`,
    backlog: { name: 'swarmloop', milestone: 6, fixesMain: 'swarmloop' },
    startedBy: 'inshop',
    mainAtStart: [{ repository: 'swarmloop', state: 'red' }],
    stepStartedAt: '2026-01-01T11:31:00.000Z',
    updatedAt: '2026-01-01T11:31:00.000Z',
    launches: [{ phases: [...PHASES], fromStep: null, createdAt: '2026-01-01T06:38:00.000Z' }],
    metrics: {
      ...flowView().metrics,
      durationMs: 5 * 3_600_000 + 22 * 60_000,
      tokens: 14_200_000,
      usd: 10.32,
      cpuPeak: 610,
      memPeak: 3.8 * 1024 ** 3,
    },
    phases: PHASES.map((phase) => ({
      phase,
      steps: PHASE_STEPS[phase].map((name) => ({
        name,
        status: BOARD[name]?.status ?? statusOf(name),
        current: name === 'implement',
        attempts: BOARD[name]?.attempts ?? (statusOf(name) === 'waiting' ? 0 : 1),
      })),
    })),
    returns: [
      {
        counter: 'review',
        count: 4,
        from: 'code-review',
        to: 'implement',
        why: 'The task stays unmet while implement changes nothing. It first runs the whole server suite the way CI does, under seeds 1, 20260101 and 987654321, and fixes a test that fails in the full run but passes alone. Only when nothing turns red does it report that it found no cause.',
        at: '2026-01-01T09:06:00.000Z',
        words: 'Code review sent it back: requirements, code',
      },
    ],
  });
}

/** The pictures and attachments of the run: their routes name the run, and the pictures are served as RUN_IMAGE. */
export function runFiles(): RunFilesView {
  const view = runFilesView();
  const own = (path: string | undefined): string | undefined => path?.replace('/files/run-1/', `/files/${RUN_KEY}/`);
  return {
    ...view,
    // The running implement step has not drawn a screenshot yet, so its Status shows no picture block.
    images: view.images
      .filter((image) => image.step !== 'implement')
      .map((image) => ({ ...image, path: own(image.path) ?? image.path })),
    attachments: view.attachments.map((file) => ({ ...file, path: own(file.path) })),
    // The browser check of the fourth checks attempt kept a report beside its screenshots.
    checkFiles: reportFiles(RUN_KEY),
    reports: [reportView(RUN_KEY)],
  };
}

/** A picture of one pixel: what the route of every screenshot of the run answers. */
export const RUN_IMAGE = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

/** The requirements document the run stored, as the server keeps it. */
const REQUIREMENTS = JSON.stringify({
  prompt: 'Show the run page the way the pictures draw it.',
  tickets: [{ key: 'PROJ-30', summary: 'Ship the field', url: 'https://jira.example/browse/PROJ-30' }],
  plan: { name: 'Run page', overview: 'One panel with tabs.', items: ['Header: one card of figures'], approved: true },
});

const PLAN_REVISION: PlanRevision = {
  version: 1,
  reason: 'The person asked for a change',
  summary: 'The header item was made smaller.',
  added: [],
  changed: ['Header: one card of figures'],
  dropped: [],
  at: '2026-01-01T11:02:00.000Z',
};

/** What the Brief & plan tab reads for the run: its brief, its plan, the plan's latest revision and no decisions, as the run is no epic. */
export function runBrief(key: string = RUN_KEY): RunBriefView {
  return {
    brief: { text: `Title of ${key}`, planned: false, instructions: [], task: null, plannerChange: null },
    requirements: requirementsView(REQUIREMENTS),
    planRevision: PLAN_REVISION,
    decisions: [],
  };
}

/** The latest stored document of a kind of the run; undefined for a kind the run stored none of. */
export function runDocument(kind: string): { kind: string; body: string; createdAt: string } | undefined {
  return kind === 'requirements' ? { kind, body: REQUIREMENTS, createdAt: '2026-01-01T10:00:00.000Z' } : undefined;
}
