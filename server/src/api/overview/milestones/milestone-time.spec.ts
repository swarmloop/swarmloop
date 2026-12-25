import { TAKES_LONGER, WAITS_FOR_YOU } from '../../../contract/views/eta';
import { sumTimes, timeOf } from './milestone-time';
import { taskRow } from './task-rows.spec-helpers';

const NOW = Date.parse('2026-11-10T08:00:00.000Z');
const DAY = 86_400_000;
/** An estimate with a time: `ms` left of `NOW`. */
const eta = (ms: number) => ({ leftMs: ms, doneAt: new Date(NOW + ms).toISOString() });

describe('timeOf', () => {
  it('is not started while every task is planned', () => {
    const time = timeOf({
      settled: [],
      rows: [taskRow(1, 'blocked', { planned: 1 })],
      status: 'queued',
      now: NOW,
      eta: null,
    });
    expect(time).toEqual({
      startedAt: null,
      endAt: null,
      finished: false,
      elapsedMs: null,
      leftMs: null,
      percentOfTime: null,
      noEstimate: null,
    });
  });

  it('runs from the earliest task that is not planned to the expected end, with the estimate', () => {
    const rows = [
      taskRow(1, 'running', { createdAt: '2026-11-06T08:00:00.000Z' }),
      taskRow(2, 'running', { createdAt: '2026-11-08T08:00:00.000Z' }),
      taskRow(3, 'blocked', { planned: 1, createdAt: '2026-11-01T08:00:00.000Z' }),
    ];
    expect(timeOf({ settled: [], rows, status: 'active', now: NOW, eta: eta(DAY) })).toEqual({
      startedAt: '2026-11-06T08:00:00.000Z',
      endAt: '2026-11-11T08:00:00.000Z',
      finished: false,
      elapsedMs: 4 * DAY,
      leftMs: DAY,
      percentOfTime: 80,
      noEstimate: null,
    });
  });

  it('has no end without an estimate, and says why in words', () => {
    const waits = timeOf({ settled: [], rows: [taskRow(1, 'blocked')], status: 'active', now: NOW, eta: null });
    expect(waits).toMatchObject({ endAt: null, leftMs: null, percentOfTime: null });
    expect(waits.noEstimate).toBe('no estimate while a task waits for you');
    const none = timeOf({ settled: [], rows: [taskRow(1, 'merged')], status: 'active', now: NOW, eta: null });
    expect(none.noEstimate).toBe('nothing left to estimate');
    const person = timeOf({
      settled: [],
      rows: [taskRow(1, 'blocked')],
      status: 'active',
      now: NOW,
      eta: WAITS_FOR_YOU,
    });
    expect(person.noEstimate).toBe('no estimate while a task waits for you');
  });

  it('says it takes longer than usual, with no end, when the estimate has no time for that reason', () => {
    const time = timeOf({ settled: [], rows: [taskRow(1, 'running')], status: 'active', now: NOW, eta: TAKES_LONGER });
    expect(time).toMatchObject({
      endAt: null,
      leftMs: null,
      percentOfTime: null,
      noEstimate: 'takes longer than usual',
    });
  });

  it('keeps the final figures of an accepted milestone: from the start to the latest merge', () => {
    const rows = [
      taskRow(1, 'merged', { createdAt: '2026-11-01T08:00:00.000Z', doneAt: '2026-11-03T08:00:00.000Z' }),
      taskRow(2, 'merged', { createdAt: '2026-11-02T08:00:00.000Z', doneAt: '2026-11-05T08:00:00.000Z' }),
    ];
    expect(timeOf({ settled: [], rows, status: 'accepted', now: NOW, eta: eta(5) })).toEqual({
      startedAt: '2026-11-01T08:00:00.000Z',
      endAt: '2026-11-05T08:00:00.000Z',
      finished: true,
      elapsedMs: 4 * DAY,
      leftMs: null,
      percentOfTime: 100,
      noEstimate: null,
    });
  });
});

describe('sumTimes', () => {
  const done = timeOf({
    settled: [],
    rows: [taskRow(1, 'merged', { createdAt: '2026-11-01T08:00:00.000Z', doneAt: '2026-11-03T08:00:00.000Z' })],
    status: 'accepted',
    now: NOW,
    eta: null,
  });
  const open = timeOf({
    settled: [],
    rows: [taskRow(2, 'running', { createdAt: '2026-11-06T08:00:00.000Z' })],
    status: 'active',
    now: NOW,
    eta: eta(DAY),
  });

  it('is finished only when all are, from the earliest start to the latest end', () => {
    expect(sumTimes([done, done], NOW)).toMatchObject({ finished: true, elapsedMs: 2 * DAY });
    expect(sumTimes([done, open], NOW)).toMatchObject({
      finished: false,
      startedAt: '2026-11-01T08:00:00.000Z',
      endAt: '2026-11-11T08:00:00.000Z',
      elapsedMs: 9 * DAY,
      leftMs: DAY,
    });
  });

  it('has no end while one open milestone has none, with its reason', () => {
    const none = timeOf({ settled: [], rows: [taskRow(3, 'blocked')], status: 'active', now: NOW, eta: null });
    expect(sumTimes([done, none], NOW)).toMatchObject({ endAt: null, noEstimate: none.noEstimate });
  });

  it('is not started when none started', () => {
    expect(sumTimes([], NOW).startedAt).toBeNull();
  });
});
