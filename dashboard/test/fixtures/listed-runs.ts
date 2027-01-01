import type { RunSummary } from '@contract/api';
import { WAITS_FOR_YOU } from '@contract/views/eta';
import { REASON } from '@contract/reasons/reason-words';
import { ACTIVE_RUN_KEYS, LISTED_RUN_KEYS, listedRun } from './run-fixtures';
import { failedRun, mergedRun, workingRun } from './overview-fixtures';
import { pictureActive, PICTURE_BACKLOG } from './overview-picture';

const MINUTE = 60_000;

/** The bar of a run's 13 flow steps, as the list counts it from their stored statuses. */
const BAR = {
  /** Every step done: a merged or done run. */
  finished: { done: 13, running: 0, waiting: 0, blocked: 0 },
  /** Six steps done and implement running. */
  implementing: { done: 6, running: 1, waiting: 6, blocked: 0 },
  /** Eight steps done and checks running. */
  checking: { done: 8, running: 1, waiting: 4, blocked: 0 },
  /** Not started. */
  planned: { done: 0, running: 0, waiting: 13, blocked: 0 },
} as const;
const CRM = 'inshop-crm-legacy-rewrite';

/** The Done rows of the approved Runs page, newest first: what each shows, as the picture draws it. */
const DRAWN = [
  {
    title: 'A failing dashboard browser test leaves a trace that shows its cause',
    key: 'browser-check-traces-mxetsj7u',
    backlog: 'swarmloop',
    milestone: 6,
    minutes: 163,
    usd: 3.24,
    clock: '21:53',
  },
  {
    title: "Install Playwright's browsers outside the cached folder",
    key: 'env-playwright-path-mxexs6b7',
    backlog: CRM,
    milestone: 1,
    minutes: 19,
    usd: 1.31,
    clock: '18:56',
  },
  {
    title: 'The branch step carries everything the plan wrote across its redraws',
    key: 'branch-names-own-writes-mxesnkot',
    backlog: 'swarmloop',
    milestone: 6,
    minutes: 49,
    usd: 4.88,
    clock: '18:34',
  },
  {
    title: 'Record the legacy API: documents, files, history, dashboard',
    key: 'api-rec-documents-mxdlo6l4',
    backlog: CRM,
    milestone: 1,
    minutes: 92,
    usd: 7.09,
    clock: '17:37',
  },
  {
    title: 'Record the legacy API: projects, tasks, statuses, types, labels',
    key: 'api-rec-projects-mxdlo6l4',
    backlog: CRM,
    milestone: 1,
    minutes: 73,
    usd: 8.14,
    clock: '16:53',
  },
  {
    title: 'A planner may always rebase a run',
    key: 'rebase-always-allowed-mxejpheb',
    backlog: 'swarmloop',
    milestone: 6,
    minutes: 65,
    usd: 2.85,
    clock: '16:17',
  },
  {
    title: 'Every resource chart shows CPU in cores on its axis and its legend alike',
    key: 'chart-units-agree-mxej68zw',
    backlog: 'swarmloop',
    milestone: 6,
    minutes: 61,
    usd: 2.79,
    clock: '16:01',
  },
  {
    title: 'Normaliser core: replace stored password hashes with a stable placeholder',
    key: 'normalise-password-hash-mxeswqj0',
    backlog: CRM,
    milestone: 1,
    minutes: 19,
    usd: 2.26,
    clock: '15:56',
  },
  {
    title: "The dashboard's browser tests give the same result on every run",
    key: 'browser-tests-steady-mxeqkx3s',
    backlog: 'swarmloop',
    milestone: 6,
    minutes: 45,
    usd: 5.1,
    clock: '15:35',
  },
  {
    title: 'Find and fix why the smoke check sometimes finds no built app',
    key: 'smoke-check-fix-mxes2ipm',
    backlog: CRM,
    milestone: 1,
    minutes: 15,
    usd: 2.98,
    clock: '15:35',
  },
] as const;

/** The keys of the Done rows the picture draws, newest first. */
export const DRAWN_RUN_KEYS: string[] = DRAWN.map(({ key }) => key);

/** The older merged rows that bring the Done count to the picture's 462 with the drawn, today's and listed rows. */
const OLDER_COUNT = 462 - DRAWN.length - 1 - LISTED_RUN_KEYS.length;

/** The planned rows the picture counts: waiting for their turn. */
const PLANNED_COUNT = 22;

/** A merged run that ended at a clock time of 1 January 2026, UTC. */
function drawnRun({ title, key, backlog, milestone, minutes, usd, clock }: (typeof DRAWN)[number]): RunSummary {
  const endedAt = `2026-01-01T${clock}:00.000Z`;
  return mergedRun(key, {
    title,
    outcome: 'merged',
    steps: BAR.finished,
    endedAt,
    durationMs: minutes * MINUTE,
    usd,
    backlog: { name: backlog, milestone },
  });
}

/** A merged run older than every listed one, one every two hours back from the day before the listed rows began. */
function olderRun(index: number): RunSummary {
  const endedAt = new Date(Date.UTC(2025, 11, 30, 18) - index * 2 * 3_600_000).toISOString();
  return mergedRun(`run-older-${String(index + 1).padStart(3, '0')}`, {
    outcome: 'merged',
    steps: BAR.finished,
    endedAt,
    backlog: { name: 'swarmloop', milestone: 3 },
  });
}

/** A run that has not started: it waits for the one before it. */
function plannedRun(index: number): RunSummary {
  return workingRun(`run-planned-${String(index + 1).padStart(2, '0')}`, {
    status: 'waiting',
    state: 'waiting',
    stateReason: { code: REASON.notStarted, message: 'Waits for the run before it', on: 'backlog' },
    eta: undefined,
    steps: BAR.planned,
  });
}

/** One of the four active runs of the picture, in its backlog's first milestone. */
function pictureRun(index: number): Partial<RunSummary> {
  return { ...pictureActive()[index], backlog: { name: PICTURE_BACKLOG, milestone: 1 } };
}

/** A working run of the list: the first two are the picture's, the first at checks and the second an epic, the rest at implement. */
function activeRun(key: string, index: number): RunSummary {
  if (index === 0) return workingRun(key, { ...pictureRun(3), steps: BAR.checking });
  if (index === 1) return workingRun(key, pictureRun(4));
  return workingRun(key, { backlog: { name: 'swarmloop', milestone: 3 }, steps: BAR.implementing });
}

let built: RunSummary[] | undefined;

/** The rows of the fixture `/runs` answers and of its socket, built once per process: no answer changes them. */
export function listedRuns(): RunSummary[] {
  built ??= builtListedRuns();
  return built;
}

/** Every row the fixture `/runs` answers hold: the drawn Done rows, today's three, the listed Done and active ones, the older Done ones and the planned ones. */
function builtListedRuns(): RunSummary[] {
  return [
    ...DRAWN.map(drawnRun),
    workingRun('run-working', { ...pictureRun(0), steps: BAR.implementing }),
    failedRun('run-question', {
      stateReason: { code: REASON.checkFailed, message: 'Checks failed three times' },
      eta: WAITS_FOR_YOU,
      ...pictureRun(1),
    }),
    mergedRun('run-merged', { steps: BAR.finished }),
    ...LISTED_RUN_KEYS.map((key, index) => ({ ...listedRun(key, index), steps: BAR.finished })),
    workingRun('run-merge-wait', { ...pictureRun(2), steps: BAR.finished }),
    ...ACTIVE_RUN_KEYS.map((key, index) => activeRun(key, index)),
    ...Array.from({ length: OLDER_COUNT }, (_, index) => olderRun(index)),
    ...Array.from({ length: PLANNED_COUNT }, (_, index) => plannedRun(index)),
  ];
}
