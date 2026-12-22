import { emptyChange, type LiveChange } from './change';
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

  it('passes the login of the socket to the definition', async () => {
    const { watches, join } = setup();
    const logins: Array<string | null> = [];
    watches.define('step', {
      first: (_query, login) => {
        logins.push(login);
        return Promise.resolve({ part: {}, state: 0 });
      },
      next: () => Promise.resolve(null),
    });
    join('a', 'ann');
    join('b', null);
    await watches.watch('a', 'step', {});
    await watches.watch('b', 'step', {});
    expect(logins).toEqual(['ann', null]);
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
          reads.push(() => resolve(slow.next(query, login, state)));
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
});
