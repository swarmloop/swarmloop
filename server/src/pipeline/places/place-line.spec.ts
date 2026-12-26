import { handOverTurns, orderEntries, type LineEntry, type PlaceEntry } from './place-line';

const entry = (id: string, position: number, order = 0, runNow = false): PlaceEntry => ({
  id,
  position,
  order,
  runNow,
});

const line = (source: string, entries: PlaceEntry[]): LineEntry[] => entries.map((one) => ({ source, entry: one }));

/** The ids each source took, in the order it took them. */
function taken(chosen: Map<string, PlaceEntry[]>): Record<string, string[]> {
  return Object.fromEntries([...chosen].map(([source, entries]) => [source, entries.map((one) => one.id)]));
}

describe('orderEntries', () => {
  it('puts a run-now task first, then entries by position, then a task`s parts in plan order', () => {
    const ordered = orderEntries([
      entry('late', 5),
      entry('part-2', 2, 1),
      entry('now', 9, 0, true),
      entry('part-1', 2, 0),
      entry('early', 1),
    ]);

    expect(ordered.map((one) => one.id)).toEqual(['now', 'early', 'part-1', 'part-2', 'late']);
  });
});

describe('handOverTurns', () => {
  it('gives an epic first in its backlog every free place it has ready parts for, and the task behind it none', () => {
    const parts = [0, 1, 2, 3, 4].map((order) => entry(`part-${order}`, 1, order));
    const turns = new Map([['backlog:1', [...line('epic:e', parts), ...line('backlog:1', [entry('task', 2)])]]]);

    const { chosen } = handOverTurns(turns, null, 4);

    expect(taken(chosen)).toEqual({ 'epic:e': ['part-0', 'part-1', 'part-2', 'part-3'] });
  });

  it('gives the task behind the epic a place when the epic offers no ready part for it', () => {
    const parts = [0, 1].map((order) => entry(`part-${order}`, 1, order));
    const turns = new Map([['backlog:1', [...line('epic:e', parts), ...line('backlog:1', [entry('task', 2)])]]]);

    const { chosen } = handOverTurns(turns, null, 4);

    expect(taken(chosen)).toEqual({ 'epic:e': ['part-0', 'part-1'], 'backlog:1': ['task'] });
  });

  it('serves a run-now task of a later position before an earlier one', () => {
    const turns = new Map([['backlog:1', [...line('backlog:1', [entry('first', 1), entry('now', 7, 0, true)])]]]);

    expect(taken(handOverTurns(turns, null, 1).chosen)).toEqual({ 'backlog:1': ['now'] });
  });

  it('goes in turn between backlogs, from the turn served last', () => {
    const turns = new Map([
      ['backlog:1', line('backlog:1', [entry('a1', 1), entry('a2', 2)])],
      ['backlog:2', line('backlog:2', [entry('b1', 1), entry('b2', 2)])],
    ]);

    const first = handOverTurns(turns, null, 1);
    const second = handOverTurns(turns, first.last, 1);

    expect(first.last).toBe('backlog:1');
    expect(taken(first.chosen)).toEqual({ 'backlog:1': ['a1'] });
    expect(second.last).toBe('backlog:2');
    expect(taken(second.chosen)).toEqual({ 'backlog:2': ['b1'] });
  });

  it('keeps the turn served last when no place is handed', () => {
    const turns = new Map([['backlog:1', line('backlog:1', [entry('a1', 1)])]]);

    const { chosen, last } = handOverTurns(turns, 'backlog:1', 0);

    expect(chosen.size).toBe(0);
    expect(last).toBe('backlog:1');
  });

  it('goes on after the turn served last even when that turn has no line any more', () => {
    const turns = new Map([
      ['backlog:1', line('backlog:1', [entry('a1', 1)])],
      ['backlog:3', line('backlog:3', [entry('c1', 1)])],
    ]);

    expect(taken(handOverTurns(turns, 'backlog:2', 1).chosen)).toEqual({ 'backlog:3': ['c1'] });
  });

  it('makes an epic outside a backlog a turn of its own beside a backlog turn', () => {
    const turns = new Map([
      ['backlog:1', line('backlog:1', [entry('task', 1)])],
      ['epic:alone', line('epic:alone', [entry('part-0', 1), entry('part-1', 1, 1)])],
    ]);

    expect(taken(handOverTurns(turns, null, 2).chosen)).toEqual({
      'backlog:1': ['task'],
      'epic:alone': ['part-0'],
    });
  });
});
