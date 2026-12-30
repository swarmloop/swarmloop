import { partEvent, runEvent } from './observe-reads';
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

describe('the event of a run that waits on its merge with no merge request', () => {
  it('tells the backlog planner once, whether or not the wait is flagged unwatched', () => {
    const waiting = (flag: object) =>
      ({
        key: 'b-2',
        state: 'waiting',
        stateReason: JSON.stringify({ code: 'READY_TO_MERGE', message: 'Ready to merge', on: 'merge', ...flag }),
      }) as unknown as PassRun;

    expect(runEvent(waiting({ unwatched: true }), false)).toEqual({ kind: 'no-request', key: 'no-request:b-2' });
    expect(runEvent(waiting({}), false)).toEqual({ kind: 'no-request', key: 'no-request:b-2' });
  });
});
