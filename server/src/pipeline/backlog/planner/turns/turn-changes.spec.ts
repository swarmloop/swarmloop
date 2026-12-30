import { decodeSeen, diffSeen, encodeSeen, stateLinesOf } from './turn-changes';
import type { TaskState, TurnState } from './turn-state';

function task(slug: string, overrides: Partial<TaskState> = {}): TaskState {
  return {
    slug,
    title: slug,
    description: `Do ${slug}`,
    status: 'waiting',
    revision: 0,
    wait: '',
    runKey: null,
    repositories: ['web'],
    covers: [],
    depends: [],
    files: [],
    attachments: [],
    pictures: [],
    fixesMain: null,
    tunesChecks: null,
    reason: null,
    subtasks: [],
    ...overrides,
  };
}

function stateOf(tasks: TaskState[], decisions: { id: number; text: string }[] = []): TurnState {
  const held = decisions.map((item) => ({ ...item, who: 'owner', milestone: null }));
  return {
    backlog: {
      id: 1,
      name: 'alpha',
      repositories: [{ name: 'web', address: null, commit: 'abc123' }],
      readOnly: [],
      mergeMode: 'green',
      paused: false,
    },
    active: {
      number: 1,
      title: 'First',
      goal: 'ship',
      status: 'active',
      requirements: [{ ref: 'M1.R1', text: 'first', status: 'open' }],
      tasks,
    },
    planned: [],
    items: [],
    decisions: held,
    oldDecisions: { count: 0, last: null },
    messages: [],
    olderMessages: 0,
    messagesOfTurn: [],
    lastSeen: null,
    events: [],
  };
}

describe('turn changes', () => {
  it('keys the state lines by backlog, milestone, requirement and task', () => {
    const lines = stateLinesOf(stateOf([task('a')]));

    expect(Object.keys(lines)).toEqual(['backlog', 'milestone:1', 'requirement:M1.R1', 'task:a']);
  });

  it('reports a new or changed line with its current text, a gone key and a changed brief, and nothing else', () => {
    const seen = decodeSeen(encodeSeen(stateOf([task('keep'), task('edit'), task('drop'), task('start')])));

    const changes = diffSeen(
      seen!,
      stateOf([
        task('keep'),
        task('edit', { description: 'Edited' }),
        task('new'),
        task('start', { runKey: 'start-1', status: 'running' }),
      ]),
    );

    expect(changes.changed.map((item) => item.key)).toEqual(['task:edit', 'task:new', 'task:start']);
    expect(changes.changed[2].text).toContain('run start-1');
    expect(changes.gone).toEqual(['task:drop']);
    expect(changes.briefs).toEqual(['edit']);
  });

  it('shows a task whose revision moved as changed, with the new revision', () => {
    const seen = decodeSeen(encodeSeen(stateOf([task('a'), task('b')])));

    const changes = diffSeen(seen!, stateOf([task('a'), task('b', { revision: 3 })]));

    expect(changes.changed.map((item) => item.key)).toEqual(['task:b']);
    expect(changes.changed[0].text).toContain('revision 3');
  });

  it('shows a task that tunes the checks of a repository with that line', () => {
    const lines = stateLinesOf(stateOf([task('tune', { tunesChecks: 'web' })]));

    expect(lines['task:tune']).toContain('    tunes the checks and CI of web');
  });

  it('shows a task that gains a pictures line as changed, and no other task', () => {
    const seen = decodeSeen(encodeSeen(stateOf([task('a'), task('b', { runKey: 'b-1' })])));

    const changes = diffSeen(
      seen!,
      stateOf([
        task('a'),
        task('b', {
          runKey: 'b-1',
          pictures: [{ id: 'run-1:drawn-home-20x10-light.png', page: 'home', scheme: 'light' }],
        }),
      ]),
    );

    expect(changes.changed.map((item) => item.key)).toEqual(['task:b']);
    expect(changes.changed[0].text).toContain('pictures: run-1:drawn-home-20x10-light.png (home, light)');
  });

  it('shows a task named like an Object property as new when the seen state does not hold it', () => {
    const seen = decodeSeen(encodeSeen(stateOf([task('a')])));

    const changes = diffSeen(seen!, stateOf([task('a'), task('constructor'), task('toString')]));

    expect(changes.changed.map((item) => item.key)).toEqual(['task:constructor', 'task:toString']);
    expect(changes.briefs).toEqual([]);
  });

  it('reports the holding decisions the chat has not seen, oldest first, and the seen ones that ended', () => {
    const seen = decodeSeen(
      encodeSeen(
        stateOf(
          [],
          [
            { id: 1, text: 'a' },
            { id: 2, text: 'b' },
          ],
        ),
      ),
    );

    const changes = diffSeen(
      seen!,
      stateOf(
        [],
        [
          { id: 2, text: 'b' },
          { id: 3, text: 'c' },
          { id: 4, text: 'd' },
        ],
      ),
    );

    expect(changes.decisions.map((item) => item.text)).toEqual(['c', 'd']);
    expect(changes.ended).toEqual([1]);
    expect(changes.changed).toEqual([]);
  });

  it('counts a missing or unreadable seen state as none', () => {
    expect(decodeSeen(null)).toBeNull();
    expect(decodeSeen('{nope')).toBeNull();
    expect(decodeSeen('"text"')).toBeNull();
    expect(decodeSeen('{"lines":{},"briefs":{},"decisions":["1"]}')).toBeNull();
  });

  it('reads a seen state of the older shape, with one newest decision id, as none', () => {
    expect(decodeSeen('{"lines":{},"briefs":{},"decision":7}')).toBeNull();
  });

  it('round-trips the state it encodes', () => {
    const state = stateOf([task('a')], [{ id: 7, text: 'x' }]);

    expect(decodeSeen(encodeSeen(state))).toEqual({
      lines: stateLinesOf(state),
      briefs: { a: expect.stringMatching(/^[0-9a-f]{12}$/) },
      decisions: [7],
    });
  });
});
