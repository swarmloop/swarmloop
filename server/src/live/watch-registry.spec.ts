import { currentOperations, onOperationEnd, recordStatement, type OperationReport } from '../core/runtime/operation';
import { emptyChange, type LiveChange, type WatchChange } from './change';
import { LiveWatches, type WatchDefinition, type WatchSocket } from './watch-registry';

type Sent = { id: string; event: string; payload: unknown };

function setup(): { watches: LiveWatches; sent: Sent[]; join: (id: string, login: string | null) => void } {
  const watches = new LiveWatches();
  const sent: Sent[] = [];
  const join = (id: string, login: string | null): void => {
    const socket: WatchSocket = { id, login, emit: (event, payload) => void sent.push({ id, event, payload }) };
    watches.connect(socket);
  };
  return { watches, sent, join };
}

/** A read whose answer is a number the test moves; the part is the answer when it differs from the state. */
function counter(answer: { value: number }): WatchDefinition {
  return {
    first: (_query, _login) => Promise.resolve({ part: { view: answer.value }, state: answer.value }),
    next: (_query, _login, state) =>
      Promise.resolve(state === answer.value ? null : { part: { changed: answer.value }, state: answer.value }),
    heeds: (changes, _backlogChanges, query) => changes.some((change) => change.key === (query as { key: string }).key),
  };
}

const runChange = (key: string): LiveChange => ({ kind: 'run', key, columns: ['title'] });

describe('LiveWatches', () => {
  it('sends the whole view on watch, with the query words', async () => {
    const { watches, sent, join } = setup();
    const answer = { value: 1 };
    watches.define('step', counter(answer));
    join('a', 'ann');
    expect(await watches.watch('a', 'step', { key: 'run-1' })).toBe(true);
    expect(sent).toEqual([{ id: 'a', event: 'step', payload: { key: 'run-1', part: { view: 1 } } }]);
  });

  it('calls a shared read once, with the login of the socket that started it, and a per-login read once for each login', async () => {
    const { watches, join } = setup();
    const shared: Array<string | null> = [];
    const own: Array<string | null> = [];
    const definition = (logins: Array<string | null>): WatchDefinition => ({
      first: (_query, login) => {
        logins.push(login);
        return Promise.resolve({ part: {}, state: 0 });
      },
      next: () => Promise.resolve(null),
    });
    watches.define('step', definition(shared));
    watches.define('readiness', { ...definition(own), perLogin: true });
    join('a', 'ann');
    join('b', null);
    join('c', 'ann');
    for (const id of ['a', 'b', 'c']) {
      await watches.watch(id, 'step', {});
      await watches.watch(id, 'readiness', {});
    }
    expect(shared).toEqual(['ann']);
    expect(own).toEqual(['ann', null]);
  });

  it('holds a read once for two sockets and sends each of its parts to both', async () => {
    const { watches, sent, join } = setup();
    const answer = { value: 1 };
    const reads = { first: 0, next: 0 };
    const held = counter(answer);
    watches.define('step', {
      ...held,
      first: (query, login) => {
        reads.first += 1;
        return held.first(query, login);
      },
      next: (query, login, state, changes) => {
        reads.next += 1;
        return held.next(query, login, state, changes);
      },
    });
    join('a', null);
    join('b', null);
    const query = { key: 'run-1' };
    await Promise.all([watches.watch('a', 'step', query), watches.watch('b', 'step', query)]);
    answer.value = 2;
    await watches.onBatch([runChange('run-1')], []);
    expect(reads).toEqual({ first: 1, next: 1 });
    expect(sent).toEqual([
      { id: 'a', event: 'step', payload: { key: 'run-1', part: { view: 1 } } },
      { id: 'b', event: 'step', payload: { key: 'run-1', part: { view: 1 } } },
      { id: 'a', event: 'step', payload: { key: 'run-1', part: { changed: 2 } } },
      { id: 'b', event: 'step', payload: { key: 'run-1', part: { changed: 2 } } },
    ]);
  });

  it('gives a socket that joins a held read the held view whole, with no read', async () => {
    const { watches, sent, join } = setup();
    const answer = { value: 1 };
    let reads = 0;
    const held = counter(answer);
    watches.define('step', {
      ...held,
      first: (query, login) => {
        reads += 1;
        return held.first(query, login);
      },
    });
    join('a', null);
    join('b', null);
    await watches.watch('a', 'step', { key: 'run-1' });
    answer.value = 2;
    await watches.refresh('step');
    sent.length = 0;
    expect(await watches.watch('b', 'step', { key: 'run-1' })).toBe(true);
    expect(reads).toBe(1);
    expect(sent).toEqual([{ id: 'b', event: 'step', payload: { key: 'run-1', part: { view: 2 } } }]);
  });

  it('serves a socket that joins while the first read runs from that read, with no read of its own', async () => {
    const { watches, sent, join } = setup();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const reads = { first: 0, next: 0 };
    watches.define('step', {
      first: async () => {
        reads.first += 1;
        await gate;
        return { part: { view: 1 }, state: 1 };
      },
      next: () => {
        reads.next += 1;
        return Promise.resolve(null);
      },
    });
    join('a', null);
    join('b', null);
    const first = watches.watch('a', 'step', {});
    await Promise.resolve();
    await Promise.resolve();
    const second = watches.watch('b', 'step', {});
    release();
    expect(await Promise.all([first, second])).toEqual([true, true]);
    expect(reads).toEqual({ first: 1, next: 0 });
    expect(sent.map((entry) => [entry.id, (entry.payload as { part: unknown }).part])).toEqual([
      ['a', { view: 1 }],
      ['b', { view: 1 }],
    ]);
  });

  it('gives a joining socket the whole of a definition that says what its whole is', async () => {
    const { watches, sent, join } = setup();
    watches.define('runs', {
      first: () => Promise.resolve({ part: 'first', state: [1, 2] }),
      next: () => Promise.resolve(null),
      whole: (state) => ({ items: state }),
    });
    join('a', null);
    join('b', null);
    await watches.watch('a', 'runs', { q: 'active' });
    await watches.watch('b', 'runs', { q: 'active' });
    expect(sent.map((entry) => (entry.payload as { part: unknown }).part)).toEqual(['first', { items: [1, 2] }]);
  });

  it('keeps a read while a socket watches it and drops it with the last one', async () => {
    const { watches, join } = setup();
    watches.define('step', counter({ value: 1 }));
    join('a', null);
    join('b', null);
    await watches.watch('a', 'step', { key: 'run-1' });
    await watches.watch('b', 'step', { key: 'run-1' });
    watches.forget('a');
    expect(watches.watching('step')).toBe(true);
    watches.forget('b', 'step');
    expect(watches.watching('step')).toBe(false);
  });

  it('hands next only the changes of the batch it heeds', async () => {
    const { watches, join } = setup();
    const given: WatchChange[][] = [];
    watches.define('step', {
      first: () => Promise.resolve({ part: 'whole', state: 0 }),
      next: (_query, _login, _state, changes) => {
        given.push([...changes]);
        return Promise.resolve(null);
      },
      heeds: (changes, _backlogChanges, query) =>
        changes.some((change) => change.key === (query as { key: string }).key),
    });
    join('a', null);
    await watches.watch('a', 'step', { key: 'run-1' });
    await watches.onBatch([runChange('run-1'), runChange('run-2'), runChange('run-1')], []);
    expect(given).toEqual([[runChange('run-1'), runChange('run-1')]]);
  });

  it('hands next each backlog change of the batch it heeds, named by its backlog', async () => {
    const { watches, join } = setup();
    const given: WatchChange[][] = [];
    watches.define('figures', {
      first: () => Promise.resolve({ part: 'whole', state: 0 }),
      next: (_query, _login, _state, changes) => {
        given.push([...changes]);
        return Promise.resolve(null);
      },
      heeds: (_changes, backlogChanges) => backlogChanges.some(({ backlog }) => backlog !== 'beta'),
    });
    join('a', null);
    await watches.watch('a', 'figures', {});
    await watches.onBatch([], [emptyChange('alpha'), emptyChange('beta')]);
    await watches.onBatch([], [emptyChange('beta')]);
    expect(given).toEqual([[{ kind: 'backlog', backlog: 'alpha' }]]);
  });

  it('calls no read for a batch of only a backlog change unless its definition heeds backlog changes', async () => {
    const { watches, sent, join } = setup();
    const asked: string[] = [];
    const read = (name: string, heeds?: WatchDefinition['heeds']): WatchDefinition => ({
      first: () => Promise.resolve({ part: 'whole', state: 0 }),
      next: () => {
        asked.push(name);
        return Promise.resolve({ part: 'changed', state: 1 });
      },
      ...(heeds ? { heeds } : {}),
    });
    watches.define(
      'step',
      read('step', (changes) => changes.some((change) => change.key === 'run-1')),
    );
    watches.define(
      'runs',
      read('runs', (changes) => changes.length > 0),
    );
    watches.define('readiness', read('readiness'));
    watches.define(
      'figures',
      read('figures', (_changes, backlogChanges) => backlogChanges.length > 0),
    );
    join('a', null);
    for (const name of ['step', 'runs', 'readiness', 'figures']) await watches.watch('a', name, { key: 'run-1' });
    sent.length = 0;

    await watches.onBatch([], [emptyChange('alpha')]);

    expect(asked).toEqual(['figures']);
    expect(sent.map(({ event }) => event)).toEqual(['figures']);
  });

  it('hands next the changes of every batch that joined its queued call', async () => {
    const { watches, join } = setup();
    const given: WatchChange[][] = [];
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    watches.define('step', {
      first: () => Promise.resolve({ part: 'whole', state: 0 }),
      next: async (_query, _login, _state, changes) => {
        given.push([...changes]);
        if (given.length === 1) {
          await gate;
        }
        return null;
      },
      heeds: () => true,
    });
    join('a', null);
    await watches.watch('a', 'step', {});
    const running = watches.onBatch([runChange('run-1')], []);
    await Promise.resolve();
    const joined = [watches.onBatch([runChange('run-2')], []), watches.onBatch([runChange('run-3')], [])];
    release();
    await Promise.all([running, ...joined]);
    expect(given).toEqual([[runChange('run-1')], [runChange('run-2'), runChange('run-3')]]);
  });

  it('hands next the changes a refresh is given, and none when it has none', async () => {
    const { watches, join } = setup();
    const given: WatchChange[][] = [];
    watches.define('transcript', {
      first: () => Promise.resolve({ part: 'whole', state: 0 }),
      next: (_query, _login, _state, changes) => {
        given.push([...changes]);
        return Promise.resolve(null);
      },
    });
    join('a', null);
    await watches.watch('a', 'transcript', {});
    const event: WatchChange = { kind: 'event', key: 'run-1', step: 'implement', seq: 7 };
    await watches.refresh('transcript', undefined, [event]);
    await watches.refresh('transcript');
    expect(given).toEqual([[event], []]);
  });

  it('sends nothing when the first call gives none, and holds the watch', async () => {
    const { watches, sent, join } = setup();
    watches.define('signIn', {
      first: () => Promise.resolve(null),
      next: () => Promise.resolve(null),
    });
    join('a', 'ann');
    expect(await watches.watch('a', 'signIn', {})).toBe(false);
    expect(sent).toEqual([]);
    expect(watches.watching('signIn')).toBe(true);
  });

  it('keeps one read waiting behind a slow one, however many refreshes are asked for', async () => {
    const { watches, sent, join } = setup();
    const answer = { value: 1 };
    const reads: Array<() => void> = [];
    const slow = counter(answer);
    watches.define('step', {
      ...slow,
      next: (query, login, state) =>
        new Promise((resolve) => {
          reads.push(() => resolve(slow.next(query, login, state, [])));
        }),
    });
    join('a', null);
    await watches.watch('a', 'step', { key: 'run-1' });
    answer.value = 2;
    const running = watches.refresh('step');
    await Promise.resolve();
    expect(reads).toHaveLength(1);
    const waiting = [watches.refresh('step'), watches.refresh('step'), watches.refresh('step')];
    reads[0]();
    await running;
    await Promise.resolve();
    expect(reads).toHaveLength(2);
    reads[1]();
    await Promise.all(waiting);
    expect(reads).toHaveLength(2);
    expect(sent).toHaveLength(2);
  });

  it('refreshes with only a non-null part', async () => {
    const { watches, sent, join } = setup();
    const answer = { value: 1 };
    watches.define('step', counter(answer));
    join('a', null);
    await watches.watch('a', 'step', { key: 'run-1' });
    await watches.refresh('step');
    expect(sent).toHaveLength(1);
    answer.value = 2;
    await watches.refresh('step');
    expect(sent[1]).toEqual({ id: 'a', event: 'step', payload: { key: 'run-1', part: { changed: 2 } } });
    await watches.refresh('step');
    expect(sent).toHaveLength(2);
  });

  it('refreshes only the watches the match picks', async () => {
    const { watches, sent, join } = setup();
    const answer = { value: 1 };
    watches.define('step', counter(answer));
    join('a', null);
    await watches.watch('a', 'step', { key: 'run-1' });
    answer.value = 2;
    await watches.refresh('step', (query) => (query as { key: string }).key === 'run-2');
    expect(sent).toHaveLength(1);
  });

  it('forgets the watches of a socket on disconnect and one by name', async () => {
    const { watches, sent, join } = setup();
    const answer = { value: 1 };
    watches.define('step', counter(answer));
    watches.define('figures', counter(answer));
    join('a', null);
    join('b', null);
    await watches.watch('a', 'step', { key: 'run-1' });
    await watches.watch('a', 'figures', { tz: 0 });
    await watches.watch('b', 'step', { key: 'run-1' });
    sent.length = 0;
    watches.forget('a', 'step');
    answer.value = 2;
    await watches.refresh('step');
    await watches.refresh('figures');
    expect(sent.map((entry) => `${entry.id}:${entry.event}`)).toEqual(['b:step', 'a:figures']);
    watches.forget('a');
    sent.length = 0;
    answer.value = 3;
    await watches.refresh('figures');
    expect(sent).toEqual([]);
    expect(watches.watching('figures')).toBe(false);
    expect(watches.watching('step')).toBe(true);
  });

  it('refreshes only the watches whose definition heeds the batch', async () => {
    const { watches, sent, join } = setup();
    const answer = { value: 1 };
    watches.define('step', counter(answer));
    watches.define('readiness', { ...counter(answer), heeds: undefined });
    join('a', null);
    await watches.watch('a', 'step', { key: 'run-1' });
    await watches.watch('a', 'step', { key: 'run-2' });
    await watches.watch('a', 'readiness', {});
    sent.length = 0;
    answer.value = 2;
    await watches.onBatch([runChange('run-2')], [emptyChange('alpha')]);
    expect(sent.map((entry) => entry.event)).toEqual(['step']);
    await watches.onBatch([runChange('run-9')], []);
    expect(sent).toHaveLength(1);
  });

  it('says whether a name is watched', async () => {
    const { watches, join } = setup();
    watches.define('step', counter({ value: 1 }));
    join('a', null);
    expect(watches.watching('step')).toBe(false);
    await watches.watch('a', 'step', { key: 'run-1' });
    expect(watches.watching('step')).toBe(true);
  });

  it('sends to the sockets of one login only', () => {
    const { watches, sent, join } = setup();
    join('a', 'ann');
    join('b', 'bob');
    join('c', 'ann');
    watches.toPerson('ann', 'signIn', { done: true });
    expect(sent.map((entry) => entry.id)).toEqual(['a', 'c']);
  });

  it('replaces a second watch of a name and keeps each query of runs and step', async () => {
    const { watches, sent, join } = setup();
    const answer = { value: 1 };
    watches.define('figures', counter(answer));
    watches.define('step', counter(answer));
    watches.define('runs', counter(answer));
    join('a', null);
    await watches.watch('a', 'figures', { tz: 1 });
    await watches.watch('a', 'figures', { tz: 2 });
    await watches.watch('a', 'step', { key: 'run-1', step: 'plan' });
    await watches.watch('a', 'step', { key: 'run-1', step: 'implement' });
    await watches.watch('a', 'runs', { q: 'active' });
    await watches.watch('a', 'runs', { q: 'done' });
    sent.length = 0;
    answer.value = 2;
    await watches.refresh('figures');
    await watches.refresh('step');
    await watches.refresh('runs');
    expect(sent.map((entry) => entry.payload)).toEqual([
      { tz: 2, part: { changed: 2 } },
      { key: 'run-1', step: 'plan', part: { changed: 2 } },
      { key: 'run-1', step: 'implement', part: { changed: 2 } },
      { q: 'active', part: { changed: 2 } },
      { q: 'done', part: { changed: 2 } },
    ]);
  });

  it('replaces only the watch of the same step query and stops every query of a name on forget', async () => {
    const { watches, sent, join } = setup();
    const answer = { value: 1 };
    watches.define('step', counter(answer));
    join('a', null);
    const plan = { key: 'run-1', step: 'plan' };
    await watches.watch('a', 'step', plan);
    await watches.watch('a', 'step', { key: 'run-1', step: 'implement' });
    await watches.watch('a', 'step', { ...plan });
    sent.length = 0;
    answer.value = 2;
    await watches.refresh('step');
    expect(sent).toHaveLength(2);

    watches.forget('a', 'step');
    answer.value = 3;
    await watches.refresh('step');
    expect(sent).toHaveLength(2);
  });

  it('keeps the order of the parts of one watch when refreshes overlap', async () => {
    const { watches, sent, join } = setup();
    const answers = [10, 20];
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    watches.define('step', {
      first: () => Promise.resolve({ part: 'whole', state: 0 }),
      next: async (_query, _login, state) => {
        const value = answers[state as number];
        if (state === 0) {
          await gate;
        }
        return { part: value, state: (state as number) + 1 };
      },
    });
    join('a', null);
    await watches.watch('a', 'step', {});
    const slow = watches.refresh('step');
    await Promise.resolve();
    const fast = watches.refresh('step');
    release();
    await Promise.all([slow, fast]);
    expect(sent.map((entry) => (entry.payload as { part: unknown }).part)).toEqual(['whole', 10, 20]);
  });

  it('sends nothing for a watch forgotten while its call is in flight', async () => {
    const { watches, sent, join } = setup();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    watches.define('step', {
      first: async () => {
        await gate;
        return { part: 'whole', state: 0 };
      },
      next: () => Promise.resolve(null),
    });
    join('a', null);
    const started = watches.watch('a', 'step', {});
    watches.forget('a');
    release();
    expect(await started).toBe(false);
    expect(sent).toEqual([]);
  });

  it('says a watch replaced before its call ran sent nothing, and the replacing watch sent the whole view', async () => {
    const { watches, sent, join } = setup();
    watches.define('step', counter({ value: 1 }));
    join('a', null);
    const replaced = watches.watch('a', 'step', { key: 'run-1' });
    const replacing = watches.watch('a', 'step', { key: 'run-1' });
    expect(await replaced).toBe(false);
    expect(await replacing).toBe(true);
    expect(sent).toHaveLength(1);
  });

  it('logs a failing definition, sends nothing, does not reject and tries the whole view again', async () => {
    const { watches, sent, join } = setup();
    let fail = true;
    watches.define('step', {
      first: () => (fail ? Promise.reject(new Error('down')) : Promise.resolve({ part: 'whole', state: 0 })),
      next: () => Promise.resolve(null),
    });
    join('a', null);
    await expect(watches.watch('a', 'step', {})).resolves.toBe(false);
    expect(sent).toEqual([]);
    fail = false;
    await watches.refresh('step');
    expect(sent).toHaveLength(1);
  });

  it('hands the changes of a next that threw to the following call, in front of the newer ones', async () => {
    const { watches, sent, join } = setup();
    const handed: string[][] = [];
    let fail = true;
    watches.define('step', {
      first: () => Promise.resolve({ part: { view: 0 }, state: 0 }),
      next: (_query, _login, state, changes) => {
        handed.push(changes.map((change) => (change.kind === 'run' ? change.key : change.kind)));
        if (fail) {
          fail = false;
          return Promise.reject(new Error('busy'));
        }
        return Promise.resolve({ part: { changed: handed.length }, state: (state as number) + 1 });
      },
      heeds: () => true,
    });
    join('a', null);
    await watches.watch('a', 'step', {});
    sent.length = 0;

    await watches.onBatch([runChange('run-1')], []);
    expect(sent).toEqual([]);
    await watches.onBatch([runChange('run-2')], []);

    expect(handed).toEqual([['run-1'], ['run-1', 'run-2']]);
    expect(sent).toEqual([{ id: 'a', event: 'step', payload: { part: { changed: 2 } } }]);
  });

  it('answers nothing for a name nobody defined', async () => {
    const { watches, sent, join } = setup();
    join('a', null);
    expect(await watches.watch('a', 'nothing', {})).toBe(false);
    expect(sent).toEqual([]);
    expect(watches.watching('nothing')).toBe(false);
  });

  it('answers nothing for a socket nobody connected', async () => {
    const { watches, sent } = setup();
    watches.define('step', counter({ value: 1 }));
    expect(await watches.watch('zz', 'step', {})).toBe(false);
    expect(sent).toEqual([]);
  });

  it('lists the defined names in the order they were defined', () => {
    const { watches } = setup();
    watches.define('runs', counter({ value: 1 }));
    watches.define('step', counter({ value: 1 }));
    watches.define('runs', counter({ value: 2 }));
    expect(watches.names()).toEqual(['runs', 'step']);
  });

  it('counts the statements of a first and of a next call in an operation named for the watch', async () => {
    const { watches, join } = setup();
    const reports: OperationReport[] = [];
    const stop = onOperationEnd((report) => reports.push(report));
    const record = (text: string): void => recordStatement(currentOperations(), { text, values: [], rows: 1 });
    watches.define('brief', {
      first: () => {
        record('SELECT first');
        return Promise.resolve({ part: {}, state: 0 });
      },
      next: () => {
        record('SELECT next');
        return Promise.resolve({ part: {}, state: 1 });
      },
    });
    join('a', null);
    await watches.watch('a', 'brief', {});
    await watches.refresh('brief');
    stop();
    expect(reports.map((report) => [report.kind, report.name, report.statements.map((one) => one.text)])).toEqual([
      ['live', 'live brief', ['SELECT first']],
      ['live', 'live brief', ['SELECT next']],
    ]);
  });
});
