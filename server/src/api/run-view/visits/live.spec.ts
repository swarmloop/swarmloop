import { logMessages } from '../../../contract/readable-log/readable-log';
import { liveVisitKey, visitKey } from '../../../contract/steps/visit-key';
import { liveVisit } from './live';
import { runtimeFor } from '../../../integrations/agent-runtime/agent-runtime.registry';

const read = runtimeFor('claude').logEvent;

/** The launch state an attempt's stored events give: 'none' until the agent launched. */
function eventsOf(
  state: 'none' | 'launched' | 'ended',
  reads: {
    open?: { command: string; since: string };
    slowest?: { command: string; ms: number };
    first?: string;
  } = {},
) {
  return {
    launchState: async () => state,
    openCommand: async () => reads.open ?? null,
    slowestBefore: async () => [reads.slowest ?? null],
    startedAt: async () => reads.first ?? null,
  };
}

const NO_EVENTS = eventsOf('none');

describe('visit keys', () => {
  it('gives a live visit a key of its step and attempt, distinct from stored visit keys', async () => {
    const live = await liveVisit(
      NO_EVENTS,
      1,
      read,
      'implement',
      null,
      13,
      '2026-11-07T10:00:00.000Z',
      Date.parse('2026-11-07T10:01:00.000Z'),
    );
    const other = await liveVisit(
      NO_EVENTS,
      1,
      read,
      'commit',
      null,
      13,
      '2026-11-07T10:00:00.000Z',
      Date.parse('2026-11-07T10:01:00.000Z'),
    );
    const stored = [1, 2, 13].map((id) => ({ id, key: visitKey(id) }));

    const keys = [...stored.map((item) => item.key), live.key, other.key];

    expect(live.id).toBe(-1);
    expect(live.key).toBe('live-implement-14');
    expect(other.key).toBe(liveVisitKey('commit', 14));
    expect(stored.map((item) => item.key)).toEqual(['visit-1', 'visit-2', 'visit-13']);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe('running visit log', () => {
  it('holds no stored text: the transcript is paged elsewhere, so the answer does not grow with the attempt', async () => {
    const live = await liveVisit(
      eventsOf('launched'),
      1,
      read,
      'implement',
      'aaa',
      1,
      '2026-11-07T10:00:00.000Z',
      Date.now(),
    );
    expect(live.documents[0]?.body).toBe('');
    expect(live.logMessages).toEqual([]);
    expect(live).toMatchObject({ attemptId: 'aaa', logBytes: 0 });
  });

  it('shows the placeholder while the attempt has stored nothing', async () => {
    const live = await liveVisit(NO_EVENTS, 1, read, 'implement', 'aaa', 0, '2026-11-07T10:00:00.000Z', Date.now());
    expect(live.documents[0]?.body).toBe('waiting for output\n');
    expect(live.logMessages).toEqual(logMessages('waiting for output\n', read));
  });
});

describe('running visit commands', () => {
  const open = { command: 'npm run build', since: '2026-11-07T10:00:30.000Z' };
  const slowest = { command: 'git add -A', ms: 330_000 };
  const first = '2026-11-07T10:05:38.000Z';
  const previousEnd = '2026-11-07T10:00:00.000Z';
  const visitWith = (reads: Parameters<typeof eventsOf>[1], previousFinishedAt: string | null) =>
    liveVisit(
      eventsOf('launched', reads),
      1,
      read,
      'checks',
      'aaa',
      0,
      '2026-11-07T10:06:00.000Z',
      Date.now(),
      [],
      previousFinishedAt,
    );

  it('carries the command running now with its start', async () => {
    expect((await visitWith({ open }, null)).now).toEqual(open);
  });

  it('carries no command when none is open', async () => {
    expect(await visitWith({}, null)).not.toHaveProperty('now');
  });

  it('carries the wait before its first event, as a stored visit records it, and the slowest command of a long wait', async () => {
    const visit = await visitWith({ slowest, first }, previousEnd);
    expect(visit.preparedMs).toBe(338_000);
    expect(visit.slowestPrepared).toEqual(slowest);
  });

  it('carries no slowest command for a wait of 30 s or less', async () => {
    const visit = await visitWith({ slowest, first: '2026-11-07T10:00:30.000Z' }, previousEnd);
    expect(visit.preparedMs).toBe(30_000);
    expect(visit).not.toHaveProperty('slowestPrepared');
  });

  it('carries no wait before the first event is stored or when no visit came before', async () => {
    expect(await visitWith({ slowest }, previousEnd)).not.toHaveProperty('preparedMs');
    expect(await visitWith({ slowest, first }, null)).not.toHaveProperty('preparedMs');
  });
});
