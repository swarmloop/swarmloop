import type { RunSummary } from '../api';
import { REASON, type StateReason } from '../reasons/reason-words';
import { filterRuns, needsLook, needsYou, parseEnded, parsePart, isRunOutcomeFilter } from './run-list';
import { isActiveRun, workIsDone } from '../states/waits';

const ready = { code: 'READY_TO_MERGE', message: 'ready', on: 'merge' as const };
const unwatched = { ...ready, unwatched: true as const };
const gaveUp = { code: 'MERGE_WATCH_STOPPED', message: 'x', on: 'merge' as const };
const unavailable = { code: 'MERGE_WATCH_UNAVAILABLE', message: 'x', on: 'merge' as const };

describe('isActiveRun', () => {
  it('counts a working, stopped, failed and person-waiting run as active', () => {
    expect(isActiveRun('working', null)).toBe(true);
    expect(isActiveRun('stopped', null)).toBe(true);
    expect(isActiveRun('failed', null)).toBe(true);
    expect(isActiveRun('waiting', { code: 'NEEDS_ANSWERS', message: 'x', on: 'person' })).toBe(true);
  });

  it('counts a merge wait that swarmloop still watches as active', () => {
    expect(isActiveRun('waiting', ready)).toBe(true);
    expect(isActiveRun('waiting', unavailable)).toBe(true);
  });

  it('leaves merged, skipped, planned, a given-up watch and an unwatched merge wait out of active', () => {
    expect(isActiveRun('done', null)).toBe(false);
    expect(isActiveRun('waiting', gaveUp)).toBe(false);
    expect(isActiveRun('waiting', unwatched)).toBe(false);
    expect(isActiveRun('waiting', { code: 'NOT_STARTED', message: 'x', on: 'backlog' })).toBe(false);
  });
});

describe('workIsDone', () => {
  it('is true for a done run and a merge wait, whether watched or not', () => {
    expect(workIsDone('done', null)).toBe(true);
    expect(workIsDone('waiting', ready)).toBe(true);
    expect(workIsDone('waiting', unwatched)).toBe(true);
  });

  it('is false for every run that is still going, stopped or failed', () => {
    expect(workIsDone('working', null)).toBe(false);
    expect(workIsDone('waiting', { code: 'NEEDS_ANSWERS', message: 'x', on: 'person' })).toBe(false);
    expect(workIsDone('waiting', null)).toBe(false);
    expect(workIsDone('stopped', null)).toBe(false);
    expect(workIsDone('failed', null)).toBe(false);
  });
});

describe('filterRuns with merge waits', () => {
  const run = (key: string, state: RunSummary['state'], reason: RunSummary['stateReason'] = null) =>
    ({ key, name: key, title: key, state, parentKey: null, stateReason: reason }) as unknown as RunSummary;
  const runs = [
    run('watched', 'waiting', ready),
    run('none', 'waiting', unwatched),
    run('bad', 'failed'),
    run('d', 'done'),
  ];

  it('counts a watched merge wait in active and an unwatched one in done', () => {
    expect(filterRuns(runs, '', 'all').counts).toEqual({
      active: 2,
      'needs-you': 0,
      working: 2,
      done: 2,
      planned: 0,
      all: 4,
    });
  });

  it('keeps a failed run in active and the list order inside each part', () => {
    expect(filterRuns(runs, '', 'active').visible.map((r) => r.key)).toEqual(['watched', 'bad']);
    expect(filterRuns(runs, '', 'done').visible.map((r) => r.key)).toEqual(['none', 'd']);
  });
});

describe('filterRuns with planned runs', () => {
  const run = (key: string, state: RunSummary['state'], code: string | null, parentKey: string | null = null) =>
    ({
      key,
      name: key,
      title: key,
      state,
      parentKey,
      stateReason: code ? { code, message: code, on: 'backlog' } : null,
    }) as unknown as RunSummary;
  const runs = [
    run('a', 'working', null),
    run('d', 'done', null),
    run('p', 'waiting', REASON.notStarted),
    run('p-sub', 'waiting', REASON.notStarted, 'p'),
  ];
  const keys = (part: Parameters<typeof filterRuns>[2], query = '') =>
    filterRuns(runs, query, part).visible.map((r) => r.key);

  it('shows a planned group only under planned, with its subtasks', () => {
    expect(keys('planned')).toEqual(['p', 'p-sub']);
    expect(keys('active')).toEqual(['a']);
    expect(keys('done')).toEqual(['d']);
    expect(keys('all')).toEqual(['a', 'd']);
  });

  it('counts a planned group only as planned, and leaves it out of all', () => {
    expect(filterRuns(runs, '', 'all').counts).toEqual({
      active: 1,
      'needs-you': 0,
      working: 1,
      done: 1,
      planned: 1,
      all: 2,
    });
  });

  it('offers the matches of the part the list can offer, never planned ones to active or done', () => {
    expect(filterRuns(runs, 'p', 'active').otherMatches).toBe(0);
    expect(filterRuns(runs, 'd', 'done').otherMatches).toBe(0);
    expect(filterRuns(runs, 'a', 'planned').otherMatches).toBe(1);
    expect(filterRuns(runs, 'd', 'active').otherMatches).toBe(1);
    expect(filterRuns(runs, 'p', 'all').otherMatches).toBe(0);
  });

  it('parses planned as a part', () => {
    expect(parsePart('planned')).toBe('planned');
    expect(parsePart('nope')).toBe('active');
  });
});

describe('the needs-you part', () => {
  const person = { code: 'NEEDS_ANSWERS', message: 'x', on: 'person' as const };
  const run = (
    key: string,
    state: RunSummary['state'],
    reason: RunSummary['stateReason'] = null,
    parentKey: string | null = null,
  ) => ({ key, name: key, title: key, state, parentKey, stateReason: reason }) as unknown as RunSummary;
  const runs = [
    run('w', 'working'),
    run('ask', 'waiting', person),
    run('bad', 'failed'),
    run('d', 'done'),
    run('ask-sub', 'waiting', person, 'w'),
  ];

  it('is a run a planner passed on to a person or that waits for an answer, never a working, done, failed or nested one', () => {
    const passedOn = run('passed', 'waiting', { code: 'PASSED_ON', message: 'x', on: 'person' });
    expect(needsYou(runs[1])).toBe(true);
    expect(needsYou(passedOn)).toBe(true);
    expect(needsYou(runs[2])).toBe(false);
    expect(needsYou(runs[0])).toBe(false);
    expect(needsYou(runs[3])).toBe(false);
  });

  it('does not need you while its planner holds a failed or held run', () => {
    const held = run('held', 'waiting', { code: 'GIT_RULES', message: 'x', on: 'planner' });
    expect(needsYou(runs[2])).toBe(false);
    expect(needsYou(held)).toBe(false);
  });

  it('lists those groups, counts them apart from the working ones, and leaves all as active plus done', () => {
    const { visible, counts } = filterRuns(runs, '', 'needs-you');
    expect(visible.map((r) => r.key)).toEqual(['ask']);
    expect(counts).toEqual({ active: 3, 'needs-you': 1, working: 2, done: 1, planned: 0, all: 4 });
  });

  it('offers the matches that do not need you when the search finds none among the needs-you ones', () => {
    expect(filterRuns(runs, 'w', 'needs-you').otherMatches).toBe(1);
    expect(filterRuns(runs, 'bad', 'needs-you').otherMatches).toBe(1);
  });

  it('opens the group of a run that needs a look: a failed one, a held wait and a passed-on one, not a working one', () => {
    const look = (state: RunSummary['state'], stateReason: StateReason | null) =>
      needsLook({ state, stateReason, parentKey: undefined });
    expect(look('failed', { code: 'STEP_FAILED', message: 'x' })).toBe(true);
    expect(look('waiting', { code: 'GIT_RULES', message: 'x', on: 'planner' })).toBe(true);
    expect(look('waiting', { code: 'PASSED_ON', message: 'x', on: 'person' })).toBe(true);
    expect(look('working', null)).toBe(false);
  });

  it('parses needs-you as a part', () => {
    expect(parsePart('needs-you')).toBe('needs-you');
  });
});

describe('the backlog, outcome and ended filters', () => {
  const run = (key: string, extra: Partial<RunSummary>): RunSummary =>
    ({
      key,
      name: key,
      title: key,
      state: 'done',
      parentKey: null,
      stateReason: null,
      ...extra,
    }) as unknown as RunSummary;
  const runs = [
    run('a', {
      outcome: 'merged',
      endedAt: '2026-12-01T10:00:00.000Z',
      backlog: { name: 'core', milestone: 1, task: 'login' },
    }),
    run('b', { outcome: 'closed', endedAt: '2026-12-05T10:00:00.000Z', backlog: { name: 'ui', milestone: 1 } }),
    run('c', { outcome: 'skipped', endedAt: '2026-12-09T10:00:00.000Z', backlog: { name: 'core', milestone: 2 } }),
    run('d', {
      state: 'failed',
      outcome: null,
      endedAt: '2026-12-09T12:00:00.000Z',
      backlog: { name: 'core', milestone: 2 },
    }),
    run('e', { state: 'working', outcome: null }),
  ];
  const keys = (filters: Parameters<typeof filterRuns>[3], q = '', part: 'all' | 'done' = 'all') =>
    filterRuns(runs, q, part, filters).visible.map((r) => r.key);

  it('parses an ended range with either side empty and rejects anything else', () => {
    expect(parseEnded('2026-12-01T00:00:00.000Z..2026-12-05T00:00:00.000Z')).toEqual({
      from: '2026-12-01T00:00:00.000Z',
      to: '2026-12-05T00:00:00.000Z',
    });
    expect(parseEnded('2026-12-01T00:00:00.000Z..')).toEqual({ from: '2026-12-01T00:00:00.000Z', to: null });
    expect(parseEnded('..2026-12-05T00:00:00.000Z')).toEqual({ from: null, to: '2026-12-05T00:00:00.000Z' });
    expect(parseEnded('..')).toEqual({ from: null, to: null });
    for (const bad of ['', '2026-12-01', 'x..y', '2026-12-01T00:00:00.000Z..2026-12-02T00:00:00.000Z..z']) {
      expect(parseEnded(bad)).toBeNull();
    }
  });

  it('knows the four outcomes', () => {
    expect(['merged', 'closed', 'skipped', 'failed'].every(isRunOutcomeFilter)).toBe(true);
    expect(isRunOutcomeFilter('done')).toBe(false);
  });

  it('matches the text against the backlog task', () => {
    expect(keys({}, 'login')).toEqual(['a']);
  });

  it('filters by backlog, by each outcome and by an inclusive ended range', () => {
    expect(keys({ backlog: 'core' })).toEqual(['a', 'c', 'd']);
    expect(keys({ outcome: 'merged' })).toEqual(['a']);
    expect(keys({ outcome: 'closed' })).toEqual(['b']);
    expect(keys({ outcome: 'skipped' })).toEqual(['c']);
    expect(keys({ outcome: 'failed' })).toEqual(['d']);
    expect(keys({ ended: { from: '2026-12-05T10:00:00.000Z', to: '2026-12-09T10:00:00.000Z' } })).toEqual(['b', 'c']);
    expect(keys({ ended: { from: '2026-12-09T11:00:00.000Z', to: null } })).toEqual(['d']);
  });

  it('combines the three filters, and counts follow them but not the text', () => {
    const filters = {
      backlog: 'core',
      outcome: 'skipped' as const,
      ended: { from: '2026-12-08T00:00:00.000Z', to: null },
    };
    expect(keys(filters)).toEqual(['c']);
    const { counts } = filterRuns(runs, 'login', 'done', filters);
    expect(counts).toEqual({ active: 0, 'needs-you': 0, working: 0, done: 1, planned: 0, all: 1 });
  });

  it('answers as before without filters', () => {
    expect(filterRuns(runs, '', 'all').counts.all).toBe(5);
  });
});
