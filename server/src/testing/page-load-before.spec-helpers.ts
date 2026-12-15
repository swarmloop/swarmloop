/**
 * The figures of the old code, before the pages loaded once and applied changed parts.
 *
 * Source: the output of the spec 'prints the first loads, the bytes of one fake hour and the time of each live update'
 * (live-pages.e2e.spec.ts) run on commit c558cbac, the merge of the record task, which holds the old product code and the
 * record's measuring helpers. The record's own CI log was not available, so the spec was run again on that commit.
 *
 * Unit of the Overview figure: the record counted the characters of the view. In the throwaway copy that was run, that
 * count was changed to the UTF-8 bytes of the whole socket entry ({ range, part: { view } }), which is what the current
 * helper counts, so before and after use one unit. The copy was never committed.
 *
 * The old code's bytes over the fake hour vary by about 5% from run to run, so the hour figures are one run's values.
 * Times are real milliseconds on one machine; they are printed beside the after figures and never asserted.
 * A live update that ran several times under one name ('run done') holds the sum of its runs.
 */
export const BEFORE_FIGURES = {
  loads: {
    'backlog page': { bytes: 13463, ms: 17.7 },
    'backlogs list': { bytes: 395, ms: 15.6 },
    overview: { bytes: 4920, ms: 35.2 },
    'run list active': { bytes: 2709, ms: 7.9 },
    'run list all': { bytes: 3314, ms: 4.4 },
    stats: { bytes: 5210, ms: 8.9 },
  },
  hourBytes: {
    backlog: 1673535,
    backlogs: 1678058,
    overview: 1848676,
    stats: 2027146,
    done: 1679319,
    active: 1672566,
    all: 1676007,
    epic: 1958428,
  },
  updateMs: {
    'task edit': 21.5,
    pause: 3.1,
    decision: 1.8,
    'chat message': 42.8,
    'planner turn': 125.8,
    'subtask step': 19.2,
    'run done': 127.3,
  },
} as const;
