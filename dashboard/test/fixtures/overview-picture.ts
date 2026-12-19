import type {
  RunSummary,
  OverviewBlock,
  OverviewMilestonePick,
  OverviewScope,
  OverviewView,
  OverviewWorking,
} from '@contract/api';
import { STEPS } from '@contract/steps/steps';
import { overviewView } from './overview-fixtures';
import { overviewScopes } from './overview-scopes';

const HOUR = 3_600_000;
const MINUTE = 60_000;

/** The backlog of the approved pictures. */
export const PICTURE_BACKLOG = 'inshop-crm-legacy-rewrite';

export const PICTURE_GOAL =
  'Every behaviour of the legacy API and admin is recorded as steady, passing tests on the legacy code, ' +
  'and docs/PARITY.md lists every endpoint, entity, screen, command, setting and outside call with its test.';

/** Milestone 1 of the picture: 10 of 22 tasks merged, 24 h 07 min in, $135.61 spent, 44 sent back. */
const RECORDING: OverviewBlock = {
  tasks: { merged: 10, running: 4, waiting: 8, total: 22, percent: 45, epics: 3, subtasks: 22, repositories: 4 },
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
    total: { usd: 135.61, tasksUsd: 124.66, plannerUsd: 10.95, ms: 24 * HOUR + 7 * MINUTE },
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

/** An ISO time `ms` before the steady time of a screen check (SWARMLOOP_NOW), or before now without one. */
function startedAgo(ms: number): string {
  const now = Date.parse(process.env.SWARMLOOP_NOW ?? '');
  return new Date((Number.isNaN(now) ? Date.now() : now) - ms).toISOString();
}

function working(): OverviewWorking[] {
  return [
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
      sentBack: 3,
      steps: { names: [...STEPS], current: STEPS.indexOf('checks') },
      subtasks: null,
    },
    {
      key: 'inshop-41',
      slug: 'e2e-harness',
      startedAt: startedAgo(5 * HOUR + 18 * MINUTE),
      title: 'Parity e2e harness: legacy admin, Playwright at two widths, state capture, login and logout',
      usd: 20.63,
      sentBack: 7,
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
  return [{ ...rewrite, working: { runs: working(), count: 4 }, milestones: MILESTONES, all: RECORDING }, ...rest];
}

/** The Overview answer the screen check draws: the Overview fixture with the picture's scopes. */
export function overviewPictureView(): OverviewView {
  return { ...overviewView(), scopes: pictureScopes() };
}

/** The four active runs of the picture, all of its backlog: the epic that waits for a person and three that work. */
export const PICTURE_ACTIVE: Partial<RunSummary>[] = [
  {
    title: 'Parity e2e harness: legacy admin, Playwright at two widths, state capture, login and logout',
    currentStep: 'implement',
    usd: 28.05,
    durationMs: 4 * HOUR + 12 * MINUTE,
  },
  {
    title: 'Record the legacy API: clients, contacts, contact types, addresses, countries',
    taskCounts: { merged: 6, blocked: 1 },
    epic: { usd: 22.57, durationMs: 6 * HOUR + 13 * MINUTE },
    tasksNeedLook: true,
  },
  {
    title: 'Record the legacy API access matrix: every role against every endpoint',
    currentStep: 'checks',
    usd: 7.2,
    durationMs: 5 * HOUR + 30 * MINUTE,
  },
  {
    title: 'Record the legacy API: authentication, users, groups, roles, modules, languages',
    taskCounts: { waiting: 8 },
    epic: { usd: 5.97, durationMs: 6 * HOUR + 18 * MINUTE },
  },
];
