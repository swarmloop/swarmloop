import { FakeClock } from '../../../core/fake-clock.spec-helpers';
import type { ChecksPeriodReads, ChecksPeriodRows } from '../../../history/checks-figures/period-reads';
import type { LiveChange } from '../../../live/change';
import { LiveWatches } from '../../../live/watch-registry';
import { checksWatchMessage } from '../../run-inputs';
import { ChecksWatch } from './watch';

const NOW = Date.parse('2026-12-23T12:00:00.000Z');
const QUERY = { backlog: 'shop', tz: 0 };

function rowsOf(checksMs: number): ChecksPeriodRows {
  return {
    runs: [{ id: 1, doneAt: '2026-12-23T11:00:00.000Z', checksMs, ciMs: 60_000 }],
    checks: [],
    jobs: [],
    tunings: [],
    olderTunings: 0,
    windowRuns: [],
  };
}

function setup() {
  const watches = new LiveWatches();
  const answer = { checksMs: 120_000 };
  const reads: Array<{ backlog: string; since: string }> = [];
  const source = {
    read: (backlog: string, since: string) => {
      reads.push({ backlog, since });
      return Promise.resolve(rowsOf(answer.checksMs));
    },
  } as unknown as ChecksPeriodReads;
  new ChecksWatch(new FakeClock(NOW), source, watches);
  const sent: Array<{ id: string; payload: { part: Record<string, unknown> } }> = [];
  const join = (id: string) =>
    watches.connect({
      id,
      login: null,
      emit: (_event, payload) => void sent.push({ id, payload: payload as { part: Record<string, unknown> } }),
    });
  return { watches, answer, reads, sent, join };
}

const ended: LiveChange = { kind: 'run', key: 'PROJ-1', columns: ['status', 'endedAt'] };

describe('ChecksWatch', () => {
  it('answers the whole view of the backlog, its week counted back from now, and answers it whole again after a reconnect', async () => {
    const { watches, reads, sent, join } = setup();
    join('a');
    await watches.watch('a', 'checks', QUERY);
    expect(reads).toEqual([{ backlog: 'shop', since: '2026-12-16T12:00:00.000Z' }]);
    const [{ payload }] = sent;
    expect(payload).toMatchObject({
      backlog: 'shop',
      tz: 0,
      part: { view: { time: { week: { runs: 1, checksMs: 120_000 } } } },
    });
    expect((payload.part.view as { days: unknown[] }).days).toHaveLength(7);

    watches.forget('a');
    join('b');
    await watches.watch('b', 'checks', QUERY);
    expect(sent.at(-1)?.payload.part).toHaveProperty('view');
  });

  it('sends the changed parts when a change ends a run, and nothing for a run whose figures did not move', async () => {
    const { watches, answer, sent, join } = setup();
    join('a');
    await watches.watch('a', 'checks', QUERY);
    await watches.onBatch([ended], []);
    expect(sent).toHaveLength(1);
    answer.checksMs = 300_000;
    await watches.onBatch([ended], []);
    expect(sent).toHaveLength(2);
    expect(Object.keys(sent[1].payload.part)).toEqual(expect.arrayContaining(['changed']));
  });

  it('reads nothing and sends nothing for a change that ends no run', async () => {
    const { watches, answer, reads, sent, join } = setup();
    join('a');
    await watches.watch('a', 'checks', QUERY);
    answer.checksMs = 300_000;
    await watches.onBatch(
      [
        { kind: 'run', key: 'PROJ-1', columns: ['spentUsd'] },
        { kind: 'run', key: 'PROJ-1', columns: ['title'] },
        { kind: 'visit', key: 'PROJ-1', step: 'checks' },
      ],
      [],
    );
    expect(reads).toHaveLength(1);
    expect(sent).toHaveLength(1);
  });

  it('takes a backlog and a time zone from the door, or null to stop', () => {
    expect(checksWatchMessage.validate({ backlog: 'shop', tz: -60 }).error).toBeUndefined();
    expect(checksWatchMessage.validate(null).error).toBeUndefined();
    expect(checksWatchMessage.validate({ tz: 0 }).error).toBeDefined();
  });
});
