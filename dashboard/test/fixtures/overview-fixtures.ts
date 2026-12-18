import type { FlowView, OverviewBucket, OverviewView, RunSummary } from '@contract/api';
import { DONE_SHOWN, type DoneLatelyItem } from '@contract/views/overview/done';
import { WAITS_FOR_YOU } from '@contract/views/eta';
import { NEEDS_ANSWERS } from '@contract/states/run-state';
import { flowView, runSummary } from './fixtures';
import { overviewScopes } from './overview-scopes';

function run(key: string, overrides: Partial<RunSummary>): RunSummary {
  return { ...runSummary(), key, name: key, title: `Title of ${key}`, ...overrides };
}

/** A top-level run that works at its implementation step, with an estimate. */
export function workingRun(key: string, overrides: Partial<RunSummary> = {}): RunSummary {
  return run(key, { eta: { leftMs: 5 * 60_000, doneAt: '2026-01-01T00:05:00.000Z' }, ...overrides });
}

/** An epic with its task counts, its totals and no estimate. */
export function epicRun(key: string, overrides: Partial<RunSummary> = {}): RunSummary {
  return run(key, {
    taskCounts: { merged: 2, running: 1 },
    epic: { usd: 12.5, durationMs: 3_600_000 },
    ...overrides,
  });
}

/** A subtask of an epic. */
export function subtaskRun(key: string, parentKey: string, overrides: Partial<RunSummary> = {}): RunSummary {
  return run(key, { parentKey, ...overrides });
}

/** A run a backlog's milestone holds. */
export function milestoneRun(key: string, backlog: string, overrides: Partial<RunSummary> = {}): RunSummary {
  return workingRun(key, { backlog: { name: backlog, milestone: 3 }, ...overrides });
}

/** A run that waits for a person to answer a question. */
export function questionRun(key: string, overrides: Partial<RunSummary> = {}): RunSummary {
  return run(key, {
    status: 'waiting',
    state: 'waiting',
    stateReason: { code: NEEDS_ANSWERS, message: 'Waiting for your answers' },
    eta: WAITS_FOR_YOU,
    ...overrides,
  });
}

/** A run that failed. */
export function failedRun(key: string, overrides: Partial<RunSummary> = {}): RunSummary {
  return run(key, { status: 'failed', state: 'failed', ...overrides });
}

/** A merged run with its time and cost. */
export function mergedRun(key: string, overrides: Partial<RunSummary> = {}): RunSummary {
  return run(key, {
    status: 'done',
    state: 'done',
    merge: { merged: { shop: { sha: null, by: null, at: '2026-01-01T00:00:00.000Z', url: null } } },
    usd: 1.5,
    durationMs: 12 * 3_600_000 + 4 * 60_000,
    ...overrides,
  });
}

/** A flow with the given returns, one merge request and nothing else. */
export function returnsFlow(key: string, counts: number[], url = `https://example.test/${key}/pull/1`): FlowView {
  return flowView({
    key,
    mergeRequests: url ? [{ repo: 'shop', url, state: 'merged' }] : [],
    returns: counts.map((count, index) => ({ counter: `counter-${index}`, count, from: 'checks', to: 'implement' })),
  });
}

/** The item Done lately shows for a finished run: it links to the run, holds one task and no fixes unless overridden. */
export function doneItem(run: RunSummary, overrides: Partial<DoneLatelyItem> = {}): DoneLatelyItem {
  return {
    key: run.key,
    title: run.title,
    link: { run: run.key },
    run,
    runKeys: [run.key],
    finishedAt: 0,
    durationMs: run.durationMs,
    usd: run.usd,
    mergeRequest: null,
    tasks: 1,
    fixes: 0,
    kind: 'task',
    milestone: false,
    ...overrides,
  };
}

/** What the server's read answers for these runs: the first five finished top-level runs. */
export function doneItemsOf(runs: RunSummary[]): DoneLatelyItem[] {
  return runs
    .filter((one) => one.status === 'done' && one.parentKey === undefined)
    .slice(0, DONE_SHOWN)
    .map((one) => doneItem(one));
}

const WEEK_USD = [4.2, 9.8, 6.1, 18.4, 7.5, 3.3, 5.9];
const WEEK_MERGED = [2, 4, 3, 7, 3, 1, 2];

/** Seven local days, the fourth the busiest. */
function weekBuckets(): OverviewBucket[] {
  return WEEK_USD.map((usd, index) => ({
    start: `2026-01-0${index + 1}T00:00:00.000Z`,
    label: `${index + 1} Jan`,
    usd,
    merged: WEEK_MERGED[index],
    future: false,
  }));
}

/** The Overview of the week: two backlogs' active milestones, one epic and two tasks running, the week's chart and its parts. */
export function overviewView(): OverviewView {
  return {
    range: 'week',
    milestones: [
      {
        backlog: 'shop',
        number: 3,
        title: 'Checkout',
        merged: 9,
        running: 2,
        waiting: 4,
        blocked: 1,
        total: 16,
        percent: 56,
        cost: { usd: 61.4, tasksUsd: 54.9, plannerUsd: 6.5 },
        upNext: ['shop-12', 'shop-13'],
      },
      {
        backlog: 'docs',
        number: 1,
        title: 'Guides',
        merged: 3,
        running: 1,
        waiting: 6,
        blocked: 0,
        total: 10,
        percent: 30,
        cost: { usd: 12.1, tasksUsd: 10.6, plannerUsd: 1.5 },
        upNext: ['docs-4'],
      },
    ],
    running: {
      runs: [
        {
          key: 'shop-10',
          title: 'Rebuild the cart',
          kind: 'epic',
          taskCount: 3,
          startedAt: '2026-01-07T08:00:00.000Z',
          etaAt: '2026-01-07T16:00:00.000Z',
          takesLonger: false,
          usd: 14.2,
          ownUsd: 2.1,
          tasks: [
            {
              key: 'shop-10-1',
              title: 'Cart totals',
              doing: 'Implementing',
              usd: 4.4,
              etaAt: '2026-01-07T12:00:00.000Z',
              takesLonger: false,
            },
            {
              key: 'shop-10-2',
              title: 'Cart page',
              doing: 'Reviewing',
              usd: 5.1,
              etaAt: '2026-01-07T14:00:00.000Z',
              takesLonger: false,
            },
            {
              key: 'shop-10-3',
              title: 'Cart tests',
              doing: 'Waits for shop-10-2',
              usd: 2.6,
              etaAt: null,
              takesLonger: false,
            },
          ],
        },
        {
          key: 'shop-11',
          title: 'Fix the tax rounding',
          kind: 'task',
          taskCount: 0,
          startedAt: '2026-01-07T09:30:00.000Z',
          etaAt: '2026-01-07T11:00:00.000Z',
          takesLonger: false,
          usd: 3.2,
          ownUsd: 0,
          tasks: [],
        },
        {
          key: 'docs-3',
          title: 'Write the install guide',
          kind: 'task',
          taskCount: 0,
          startedAt: '2026-01-07T10:00:00.000Z',
          etaAt: null,
          takesLonger: false,
          usd: 1.8,
          ownUsd: 0,
          tasks: [],
        },
      ],
      more: 2,
    },
    period: {
      from: '2026-01-01T00:00:00.000Z',
      merged: 22,
      usd: 55.2,
      returns: 31,
      returnsPerTask: 1.4,
      buckets: weekBuckets(),
      busiest: 3,
    },
    units: {
      tasks: { count: 19, averageUsd: 2.9, medianUsd: 2.2, medianMs: 2_400_000 },
      epics: { count: 3, medianTasks: 4, averageUsd: 17.5, medianUsd: 15.8, medianMs: 21_600_000 },
    },
    returns: [
      { name: 'Checks', kind: 'check', count: 12, retired: false },
      { name: 'code', kind: 'reviewer', count: 9, retired: false },
      { name: 'CI', kind: 'check', count: 6, retired: false },
      { name: 'requirements', kind: 'reviewer', count: 4, retired: false },
      { name: 'behavior', kind: 'reviewer', count: 3, retired: false },
      { name: 'quality', kind: 'reviewer', count: 1, retired: true },
    ],
    money: { reviewers: 14.3, code: 31.2, planning: 6.4, backlogPlanner: 3.3 },
    facts: {
      firstTry: { merged: 22, firstTry: 5, allTimeOneIn: 4 },
      epicInTasks: { ratio: 6, epicUsd: 17.5, taskUsd: 2.9, epicMs: 21_600_000, taskMs: 2_400_000 },
      priciestEpic: {
        key: 'shop-2',
        title: 'Move to the new payment provider',
        tasks: 11,
        hours: 31,
        returns: 17,
        usd: 58.7,
      },
    },
    scopes: overviewScopes(),
  };
}
