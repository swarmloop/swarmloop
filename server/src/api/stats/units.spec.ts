import { epicMs, taskMs } from './units';

const START = '2026-11-10T08:00:00.000Z';

describe('the time of a task and of an epic', () => {
  it('is the time its agents worked for a task', () => {
    expect(taskMs(7, (id) => id * 1000)).toBe(7000);
  });

  it('runs from the start to done for an epic, and is none without a done time or before the start', () => {
    expect(epicMs({ createdAt: START, doneAt: '2026-11-10T10:00:00.000Z' })).toBe(7_200_000);
    expect(epicMs({ createdAt: START, doneAt: null })).toBeNull();
    expect(epicMs({ createdAt: START, doneAt: '2026-11-10T07:00:00.000Z' })).toBeNull();
  });
});
