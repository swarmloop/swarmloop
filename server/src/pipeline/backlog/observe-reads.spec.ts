import { partEvent } from './observe-reads';
import type { PassRun } from './scheduling/tick/pass-runs';

const part = (since: string): PassRun =>
  ({
    key: 'a-1-b',
    state: 'waiting',
    stateReason: JSON.stringify({ code: 'NEEDS_ANSWERS', message: 'waiting for a person', since }),
    endedAt: null,
  }) as unknown as PassRun;

describe('the event of a part that waits for a person', () => {
  it('is a new event for each wait the part enters, so a second question is told again', () => {
    const first = partEvent(part('2026-01-01T10:00:00.000Z'));
    const second = partEvent(part('2026-01-01T11:00:00.000Z'));

    expect(first?.key).toBe('needs-person:a-1-b:2026-01-01T10:00:00.000Z');
    expect(second?.key).not.toBe(first?.key);
  });
});
