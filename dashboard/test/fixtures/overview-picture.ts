import type { OverviewBlock, OverviewMilestonePick, OverviewScope, OverviewView, OverviewWorking } from '@contract/api';
import { STEPS } from '@contract/steps/steps';
import { overviewView } from './overview-fixtures';
import { overviewScopes } from './overview-scopes';

const HOUR = 3_600_000;
const MINUTE = 60_000;

const GOAL =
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
    leftMs: 10 * HOUR + 5 * MINUTE,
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

const WORKING: OverviewWorking[] = [
  {
    key: 'inshop-41',
    title: 'Browser harness: legacy admin at two widths',
    usd: 17.71,
    sentBack: 7,
    steps: { names: [...STEPS], current: STEPS.indexOf('implement') },
    subtasks: null,
  },
  {
    key: 'inshop-30',
    title: 'Clients, contacts and addresses: recorded API',
    usd: 21.51,
    sentBack: 0,
    steps: null,
    subtasks: { merged: 5, running: 1, waiting: 1, total: 7 },
  },
];

const MILESTONES: OverviewMilestonePick[] = [
  { number: 1, title: 'Record what the legacy system does', goal: GOAL, status: 'active', block: RECORDING },
  {
    number: 2,
    title: 'Rebuild the recorded behaviour',
    goal: 'Build the new system to the recording.',
    status: 'queued',
    block: QUEUED,
  },
];

/** The scopes of the approved Overview picture: the legacy rewrite at 45%, swarmloop at 85% and All backlogs. */
function pictureScopes(): OverviewScope[] {
  const [rewrite, ...rest] = overviewScopes();
  return [{ ...rewrite, working: { runs: WORKING, count: 4 }, milestones: MILESTONES, all: RECORDING }, ...rest];
}

/** The Overview answer the screen check draws: the Overview fixture with the picture's scopes. */
export function overviewPictureView(): OverviewView {
  return { ...overviewView(), scopes: pictureScopes() };
}
