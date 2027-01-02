import type {
  OverviewBlock,
  OverviewMain,
  OverviewMilestonePick,
  OverviewScope,
  OverviewTaskCounts,
  OverviewWorking,
} from '@contract/api';
import { STEPS } from '@contract/steps/steps';

const HOUR = 3_600_000;
const SINCE_MERGE_MS = 2 * HOUR + 33 * 60_000;
const LAST_MERGE_AT = '2026-01-07T09:27:00.000Z';

const MAIN: OverviewMain = { repositories: 4, red: [] };

function counts(merged: number, running: number, total: number): OverviewTaskCounts {
  return {
    merged,
    running,
    waiting: total - merged - running,
    total,
    percent: total === 0 ? 0 : Math.round((merged / total) * 100),
    epics: 3,
    subtasks: 14,
    repositories: 4,
  };
}

function money(usd: number): OverviewBlock['money'] {
  return {
    total: { usd, tasksUsd: usd - 6.5, plannerUsd: 6.5, ms: 5 * 24 * HOUR },
    epic: { usd: 17.5, ms: 6 * HOUR, finished: 3, subtasks: 5 },
    subtask: { usd: 2.9, ms: 40 * 60_000, finished: 12 },
  };
}

const SENT_BACK: OverviewBlock['sentBack'] = { review: 14, checks: 9, pipeline: 3, total: 26 };

function activeBlock(): OverviewBlock {
  return {
    tasks: counts(10, 4, 22),
    time: {
      startedAt: '2026-01-02T08:00:00.000Z',
      endAt: '2026-01-12T08:00:00.000Z',
      finished: false,
      elapsedMs: 5 * 24 * HOUR,
      leftMs: 5 * 24 * HOUR,
      percentOfTime: 50,
      noEstimate: null,
    },
    money: money(84.2),
    sentBack: SENT_BACK,
  };
}

function acceptedBlock(): OverviewBlock {
  return {
    tasks: counts(18, 0, 18),
    time: {
      startedAt: '2025-12-10T08:00:00.000Z',
      endAt: '2025-12-31T08:00:00.000Z',
      finished: true,
      elapsedMs: 21 * 24 * HOUR,
      leftMs: null,
      percentOfTime: 100,
      noEstimate: null,
    },
    money: money(131.6),
    sentBack: { review: 21, checks: 12, pipeline: 5, total: 38 },
  };
}

function queuedBlock(): OverviewBlock {
  return {
    tasks: counts(0, 0, 9),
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
}

function sumBlock(): OverviewBlock {
  return {
    tasks: counts(28, 4, 49),
    time: {
      startedAt: '2025-12-12T08:00:00.000Z',
      endAt: '2026-01-12T08:00:00.000Z',
      finished: false,
      elapsedMs: 26 * 24 * HOUR,
      leftMs: 5 * 24 * HOUR,
      percentOfTime: 84,
      noEstimate: null,
    },
    money: money(215.8),
    sentBack: { review: 35, checks: 21, pipeline: 8, total: 64 },
  };
}

function milestones(): OverviewMilestonePick[] {
  return [
    { number: 0, title: 'Foundations', goal: 'Import the old customers.', status: 'accepted', block: acceptedBlock() },
    {
      number: 1,
      title: 'Sales pipeline',
      goal: 'Move the deals to the new CRM.',
      status: 'active',
      block: activeBlock(),
    },
    { number: 2, title: 'Reports', goal: 'Rebuild the monthly reports.', status: 'queued', block: queuedBlock() },
  ];
}

const WORKING: OverviewWorking[] = [
  {
    key: 'inshop-41',
    title: 'Sync the deal stages',
    slug: 'sync-deal-stages',
    startedAt: '2026-12-01T08:00:00.000Z',
    usd: 3.4,
    sentBack: 7,
    steps: { names: [...STEPS], current: STEPS.indexOf('implement') },
    subtasks: null,
  },
  {
    key: 'inshop-30',
    title: 'Move the contact history',
    slug: 'move-contact-history',
    startedAt: '2026-12-01T09:30:00.000Z',
    usd: 21.8,
    sentBack: 2,
    steps: null,
    subtasks: { merged: 5, running: 1, waiting: 1, total: 7 },
  },
];

function scope(overrides: Partial<OverviewScope>): OverviewScope {
  return {
    backlog: null,
    paused: false,
    activePercent: null,
    activeMilestone: null,
    state: { kind: 'moving' },
    lastMergeAt: LAST_MERGE_AT,
    sinceMergeMs: SINCE_MERGE_MS,
    main: MAIN,
    working: { runs: WORKING, count: 4 },
    milestones: [],
    all: sumBlock(),
    items: { merged: 0, running: 0, waiting: 0, total: 0 },
    ...overrides,
  };
}

/** The scopes of the approved mockup: two backlogs and All backlogs. */
export function overviewScopes(): OverviewScope[] {
  return [
    scope({ backlog: 'inshop-crm-legacy-rewrite', activePercent: 45, activeMilestone: 1, milestones: milestones() }),
    scope({
      backlog: 'swarmloop',
      activePercent: 85,
      activeMilestone: 1,
      milestones: [
        {
          number: 1,
          title: 'One look',
          goal: 'Show one milestone at a glance.',
          status: 'active',
          block: { ...activeBlock(), tasks: counts(17, 2, 20) },
        },
      ],
      all: { ...activeBlock(), tasks: counts(17, 2, 20) },
    }),
    scope({}),
  ];
}
