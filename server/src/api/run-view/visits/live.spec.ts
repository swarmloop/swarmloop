import { liveVisitKey, visitKey } from '../../../contract/steps/visit-key';
import { liveVisit } from './live';

/** The launch state an attempt's stored events give: 'none' until the agent launched. */
function eventsOf(state: 'none' | 'launched' | 'ended') {
  return { launchState: async () => state };
}

const NO_EVENTS = eventsOf('none');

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
  it('holds no stored text: the transcript is paged elsewhere, so the answer does not grow with the attempt', async () => {
    const live = await liveVisit(
      eventsOf('launched'),
      1,
      'implement',
      'aaa',
      1,
      '2026-11-07T10:00:00.000Z',
      Date.now(),
    );
    expect(live.documents[0]?.body).toBe('');
    expect(live).toMatchObject({ attemptId: 'aaa', logBytes: 0 });
  });

  it('shows the placeholder while the attempt has stored nothing', async () => {
    const live = await liveVisit(NO_EVENTS, 1, 'implement', 'aaa', 0, '2026-11-07T10:00:00.000Z', Date.now());
    expect(live.documents[0]?.body).toBe('waiting for output\n');
  });
});
