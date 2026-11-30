import type { RunSummary } from '../api';
import { REASON } from '../reasons/reason-words';
import { filterRuns, isListedDone, parsePart } from './run-list';

describe('isListedDone', () => {
  const ready = { code: 'READY_TO_MERGE', message: 'ready', on: 'merge' as const };

  it('lists a done run, and a run whose work is done and waits on its merge', () => {
    expect(isListedDone('done', null)).toBe(true);
    expect(isListedDone('waiting', ready)).toBe(true);
  });

  it('leaves every run that is still going, stopped or failed in the active part', () => {
    expect(isListedDone('working', null)).toBe(false);
    expect(isListedDone('waiting', { code: 'NEEDS_ANSWERS', message: 'x', on: 'person' })).toBe(false);
    expect(isListedDone('waiting', null)).toBe(false);
    expect(isListedDone('stopped', null)).toBe(false);
    expect(isListedDone('failed', null)).toBe(false);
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
    expect(filterRuns(runs, '', 'all').counts).toEqual({ active: 1, done: 1, planned: 1, all: 2 });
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
