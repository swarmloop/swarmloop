import type { ChecksView } from '@contract/views/stats';

const min = (minutes: number): number => Math.round(minutes * 60_000);

/** A merge time on the given day of December 2026, in the viewer's time zone. */
const merged = (day: number, hour: number, minute: number): string =>
  new Date(2026, 11, day, hour, minute).toISOString();

function check(
  name: string,
  ran: [number, number],
  waited: [number, number],
  failed: [number, number],
  warn: Partial<ChecksView['checks'][number]['warn']> = {},
): ChecksView['checks'][number] {
  const figures = (index: 0 | 1) => ({
    runs: 40,
    runningMs: min(ran[index]),
    waitingMs: min(waited[index]),
    failedPct: failed[index],
  });
  return {
    name,
    day: figures(0),
    week: figures(1),
    warn: { running: false, waiting: false, failures: false, ...warn },
  };
}

const jobs: [string, number, number][] = [
  ['server-test', 21.3, 17.7],
  ['server-test-seeds (20260101)', 17.7, 16.1],
  ['server-test-seeds (1)', 16.9, 15.6],
  ['server-test-seeds (987654321)', 16.8, 17.8],
  ['dashboard-test', 6.8, 6.3],
  ['docker', 5.3, 6.0],
  ['lint', 4.5, 4.1],
];

const days: [string, number, number][] = [
  ['2026-12-17', 35, 23],
  ['2026-12-18', 29, 20],
  ['2026-12-19', 44, 20],
  ['2026-12-20', 25, 36],
  ['2026-12-21', 13, 41],
  ['2026-12-22', 13, 38],
  ['2026-12-23', 66, 21],
];

const tunings: [string, string, string, [number, number], [number, number], number][] = [
  [
    'tuning-4',
    merged(23, 17, 55),
    "The cores a browser check holds reach the renderer's browser, so its pages are never starved by other work",
    [59, 50],
    [23, 42],
    4,
  ],
  [
    'tuning-3',
    merged(19, 16, 34),
    'The checks step no longer runs eslint over the whole repository, cycles or the dashboard build, which CI runs',
    [50, 34],
    [21, 26],
    21,
  ],
  [
    'tuning-2',
    merged(14, 15, 28),
    "A check takes the cores it uses, so a run's checks run at once, and the checks run CI's lint",
    [31, 30],
    [28, 24],
    34,
  ],
  [
    'tuning-1',
    merged(13, 15, 15),
    "CI's server tests use all of the runner's cores, while agents and local checks keep half",
    [63, 31],
    [18, 28],
    38,
  ],
];

/** The Checks and CI page as measured on 23 December: the figures and rows of the approved picture. */
export function checksView(overrides: Partial<ChecksView> = {}): ChecksView {
  return {
    time: {
      day: { runs: 43, checksMs: min(66), ciMs: min(22) },
      week: { runs: 193, checksMs: min(28), ciMs: min(24) },
    },
    days: days.map(([day, checks, ci]) => ({ day, checksMs: min(checks), ciMs: min(ci) })),
    tunings: tunings.map(([key, mergedAt, title, checks, ci, runsAfter]) => ({
      key,
      title,
      mergedAt,
      before: { checksMs: min(checks[0]), ciMs: min(ci[0]) },
      after: { checksMs: min(checks[1]), ciMs: min(ci[1]) },
      runsAfter,
    })),
    olderTunings: 0,
    checks: [
      check('dashboard browser', [6.3, 3.0], [8.5, 7.0], [54, 31], { running: true, failures: true }),
      check('strict lint of changed files', [1.6, 1.1], [6.8, 1.6], [2, 2], { waiting: true }),
      check('worktree lint', [1.5, 1.0], [10.0, 4.1], [2, 2], { running: true, waiting: true }),
      check('knip', [1.4, 0.8], [8.4, 2.8], [1, 1], { running: true, waiting: true }),
      check('dashboard types', [1.1, 0.9], [5.5, 0.7], [7, 3], { waiting: true }),
      check('server types', [1.0, 1.0], [6.0, 1.0], [2, 3], { waiting: true }),
      check('script tests', [0.9, 0.4], [11.3, 3.6], [0, 0], { running: true, waiting: true }),
      check('structure', [0.2, 0.1], [9.8, 4.0], [0, 1], { waiting: true }),
      check('dashboard tree', [0.1, 0.1], [8.1, 2.7], [0, 0], { waiting: true }),
    ],
    ciJobs: {
      listed: jobs.map(([name, day, week]) => ({ name, dayMs: min(day), weekMs: min(week) })),
      underMinute: 7,
    },
    ...overrides,
  };
}
