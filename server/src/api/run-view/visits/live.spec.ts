import type { StepEvent } from '../../../contract/steps/step-events';
import { liveVisitKey, visitKey } from '../../../contract/steps/visit-key';
import { liveVisit } from './live';

type Stored = { event: StepEvent; output: string | null };

const message = (seq: number, text: string): Stored => ({
  event: { kind: 'agent.message', seq, text, chars: text.length } as StepEvent,
  output: null,
});

/** The stored events of one attempt, paged newest first like the log gives them. */
function eventsOf(all: Stored[], pageSize = 2) {
  return {
    rawPage: async (_run: number, _step: string, _attempt: string, before?: number) => {
      const older = all.filter((entry) => before === undefined || entry.event.seq < before);
      const events = older.slice(-pageSize);
      const lowest = events[0]?.event.seq ?? null;
      return { events, before: lowest !== null && older.length > events.length ? lowest : null };
    },
  };
}

const NO_EVENTS = eventsOf([]);

describe('visit keys', () => {
  it('gives a live visit a key of its step and attempt, distinct from stored visit keys', async () => {
    const live = await liveVisit(
      NO_EVENTS,
      1,
      'implement',
      null,
      13,
      '2026-11-07T10:00:00.000Z',
      Date.parse('2026-11-07T10:01:00.000Z'),
    );
    const other = await liveVisit(
      NO_EVENTS,
      1,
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
  it('holds every stored message of the attempt in order, across pages, and reads no file', async () => {
    const stored = [message(1, 'first'), message(2, 'second'), message(3, 'third')];
    const live = await liveVisit(eventsOf(stored), 1, 'implement', 'aaa', 1, '2026-11-07T10:00:00.000Z', Date.now());
    expect(live.documents[0]?.body).toBe('first\nsecond\nthird');
    expect(live).toMatchObject({ attemptId: 'aaa', logBytes: 18 });
  });

  it('shows the placeholder while the attempt has stored nothing', async () => {
    const live = await liveVisit(NO_EVENTS, 1, 'implement', 'aaa', 0, '2026-11-07T10:00:00.000Z', Date.now());
    expect(live.documents[0]?.body).toBe('waiting for output\n');
  });
});
