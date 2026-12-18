/**
 * The figures of the code on SQLite, before the server moved to PostgreSQL.
 *
 * Source: the output of the spec 'prints the first loads, the bytes of one fake hour and the time of each live update'
 * (live-pages.e2e.spec.ts) run on this commit, which holds the old product code on SQLite (better-sqlite3), the day the
 * record of the routes was made.
 *
 * Times are real milliseconds on one machine that was busy with other work (a load average of about 13 on 4 cores), so
 * they are one run's values; they are printed beside the current figures and never asserted. The bytes over the fake hour
 * vary from run to run too. A live update that ran several times under one name ('run done') holds the sum of its runs.
 * The main loop figures are read with perf_hooks.monitorEventLoopDelay over the fake hour, in real milliseconds.
 * The chat message update is 0.0 ms: the publisher times no phase for it.
 */
export const SQLITE_FIGURES = {
  loads: {
    'backlog page': { bytes: 3184, ms: 103.1 },
    'backlogs list': { bytes: 395, ms: 46.6 },
    overview: { bytes: 4920, ms: 415.3 },
    'run list active': { bytes: 2863, ms: 11.0 },
    'run list all': { bytes: 3468, ms: 13.2 },
    stats: { bytes: 4229, ms: 26.0 },
  },
  hourBytes: {
    backlog: 34731,
    backlogs: 32451,
    overview: 39438,
    stats: 34335,
    done: 32451,
    active: 32451,
    all: 32451,
    epic: 33158,
  },
  updateMs: {
    'task edit': 25.0,
    pause: 10.3,
    decision: 6.8,
    'chat message': 0.0,
    'planner turn': 21.8,
    'subtask step': 24.9,
    'run done': 76.0,
  },
  block: {
    longestMs: 63.7,
    totalMs: 941.1,
    stalls: 0,
  },
} as const;
