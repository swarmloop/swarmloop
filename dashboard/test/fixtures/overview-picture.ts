import type {
  RunSummary,
  OverviewBlock,
  OverviewMilestonePick,
  OverviewScope,
  OverviewView,
  OverviewWorking,
} from '@contract/api';
import { STEPS } from '@contract/steps/steps';
import { REASON } from '@contract/reasons/reason-words';
import { overviewScopes } from './overview-scopes';

const HOUR = 3_600_000;
const MINUTE = 60_000;

/** The backlog of the approved pictures. */
export const PICTURE_BACKLOG = 'inshop-crm-legacy-rewrite';

export const PICTURE_GOAL =
  'Every behaviour of the legacy API and admin is recorded as steady, passing tests on the legacy code, ' +
  'and docs/PARITY.md lists every endpoint, entity, screen, command, setting and outside call with its test.';

/** The money of milestone 1 in the pictures: what the progress card, the Total tile and the milestones panel show. */
export const PICTURE_COST = { usd: 143.96, tasksUsd: 130.4, plannerUsd: 13.56 };

/** Milestone 1 of the picture: 10 of 22 tasks merged, 24 h 07 min in, $143.96 spent, 44 sent back. */
const RECORDING: OverviewBlock = {
  tasks: { merged: 10, running: 5, waiting: 9, total: 22, percent: 45, epics: 3, subtasks: 22, repositories: 4 },
  time: {
    startedAt: '2026-12-14T20:03:00.000Z',
    endAt: '2026-12-16T06:15:00.000Z',
    finished: false,
    elapsedMs: 24 * HOUR + 7 * MINUTE,
    leftMs: 10 * HOUR + 30 * MINUTE,
    percentOfTime: 70,
    noEstimate: null,
  },
  money: {
    total: { ...PICTURE_COST, ms: 24 * HOUR + 7 * MINUTE },
    epic: { usd: 30, ms: 3 * HOUR + 22 * MINUTE, finished: 1, subtasks: 7 },
    subtask: { usd: 2.19, ms: HOUR + 27 * MINUTE, finished: 12 },
  },
  sentBack: { review: 22, checks: 22, pipeline: 0, total: 44 },
};

/** Milestone 2 of the picture: queued, nothing started. */
const QUEUED: OverviewBlock = {
  tasks: { merged: 0, running: 0, waiting: 9, total: 9, percent: 0, epics: 1, subtasks: 6, repositories: 4 },
  time: {
    startedAt: null,
    endAt: null,
    finished: false,
    elapsedMs: null,
    leftMs: null,
    percentOfTime: null,
    noEstimate: null,
  },
  money: { total: { usd: 0, tasksUsd: 0, plannerUsd: 0, ms: null }, epic: null, subtask: null },
  sentBack: { review: 0, checks: 0, pipeline: 0, total: 0 },
};

/** The steady time of a screen check (SWARMLOOP_NOW), or now without one. */
function steadyNow(): number {
  const now = Date.parse(process.env.SWARMLOOP_NOW ?? '');
  return Number.isNaN(now) ? Date.now() : now;
}

/** An ISO time `ms` before the steady time of a screen check. */
function startedAgo(ms: number): string {
  return new Date(steadyNow() - ms).toISOString();
}

/** The estimate of a run that still needs `leftMs` as of the steady time of a screen check. */
function etaIn(leftMs: number): NonNullable<RunSummary['eta']> {
  return { leftMs, doneAt: new Date(steadyNow() + leftMs).toISOString() };
}

function working(): OverviewWorking[] {
  return [
    {
      key: 'run-merge-wait',
      slug: 'settings-export',
      startedAt: startedAgo(2 * HOUR + 40 * MINUTE),
      title: 'Export the legacy settings, translations and mail templates to fixtures',
      usd: 9.4,
      sentBack: 0,
      steps: { names: [...STEPS], current: STEPS.indexOf('done') },
      subtasks: null,
    },
    {
      key: 'inshop-30',
      slug: 'api-rec-clients',
      startedAt: startedAgo(6 * HOUR + 13 * MINUTE),
      title: 'Record the legacy API: clients, contacts, contact types, addresses, countries',
      usd: 22.57,
      sentBack: 0,
      steps: null,
      subtasks: { merged: 5, running: 1, waiting: 1, total: 7 },
    },
    {
      key: 'inshop-31',
      slug: 'api-rec-auth',
      startedAt: startedAgo(6 * HOUR + 18 * MINUTE),
      title: 'Record the legacy API: authentication, users, groups, roles, modules, languages',
      usd: 5.97,
      sentBack: 0,
      steps: null,
      subtasks: { merged: 0, running: 1, waiting: 7, total: 8 },
    },
    {
      key: 'inshop-32',
      slug: 'api-access-matrix',
      startedAt: startedAgo(5 * HOUR + 19 * MINUTE),
      title: 'Record the legacy API access matrix: every role against every endpoint',
      usd: 6.96,
      sentBack: 0,
      steps: { names: [...STEPS], current: STEPS.indexOf('implement') },
      subtasks: null,
    },
    {
      key: 'inshop-41',
      slug: 'e2e-harness',
      startedAt: startedAgo(5 * HOUR + 18 * MINUTE),
      title: 'Parity e2e harness: legacy admin, Playwright at two widths, state capture, login and logout',
      usd: 20.63,
      sentBack: 0,
      steps: { names: [...STEPS], current: STEPS.indexOf('implement') },
      subtasks: null,
    },
  ];
}

const MILESTONES: OverviewMilestonePick[] = [
  { number: 1, title: 'Record what the legacy system does', goal: PICTURE_GOAL, status: 'active', block: RECORDING },
  {
    number: 2,
    title: 'The rewrite',
    goal: 'Build the new system to the recording.',
    status: 'queued',
    block: QUEUED,
  },
];

/** The scopes of the approved Overview picture: the legacy rewrite at 45%, swarmloop at 85% and All backlogs. */
export function pictureScopes(): OverviewScope[] {
  const [rewrite, ...rest] = overviewScopes();
  return [{ ...rewrite, working: { runs: working(), count: 5 }, milestones: MILESTONES, all: RECORDING }, ...rest];
}

/** The Overview answer the screen check draws: the picture's scopes. */
export function overviewPictureView(): OverviewView {
  return { scopes: pictureScopes() };
}

/** The five active runs of the picture, all of its backlog: the epic that waits for a person, three that work, and one that waits on its merge. */
export function pictureActive(): Partial<RunSummary>[] {
  return [
    {
      title: 'Parity e2e harness: legacy admin, Playwright at two widths, state capture, login and logout',
      currentStep: 'implement',
      usd: 28.05,
      durationMs: 4 * HOUR + 12 * MINUTE,
      eta: etaIn(24 * MINUTE),
      steps: { done: 2, running: 2, waiting: 6, blocked: 0 },
    },
    {
      title: 'Record the legacy API: clients, contacts, contact types, addresses, countries',
      taskCounts: { merged: 6, waiting: 1 },
      epic: { usd: 22.57, durationMs: 6 * HOUR + 13 * MINUTE },
    },
    {
      title: 'Export the legacy settings, translations and mail templates to fixtures',
      status: 'waiting',
      state: 'waiting',
      stateReason: { code: REASON.readyToMerge, message: 'Ready to merge', on: 'merge' },
      currentStep: 'done',
      usd: 9.4,
      durationMs: 2 * HOUR + 40 * MINUTE,
      eta: undefined,
      steps: { done: 6, running: 0, waiting: 0, blocked: 0 },
    },
    {
      title: 'Record the legacy API access matrix: every role against every endpoint',
      currentStep: 'checks',
      usd: 7.2,
      durationMs: 5 * HOUR + 30 * MINUTE,
      eta: etaIn(11 * MINUTE),
      steps: { done: 4, running: 2, waiting: 4, blocked: 0 },
    },
    {
      title: 'Record the legacy API: authentication, users, groups, roles, modules, languages',
      currentStep: 'waiting for subtasks',
      taskCounts: { running: 1, waiting: 7 },
      epic: { usd: 5.97, durationMs: 6 * HOUR + 18 * MINUTE },
      eta: etaIn(5 * HOUR),
    },
  ];
}
