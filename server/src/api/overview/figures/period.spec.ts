import { allTimeWindow, type FirstTimes } from './period';

const WARSAW = -60;
// 12:30 in Warsaw on 2026-11-10.
const NOW = Date.parse('2026-11-10T11:30:00.000Z');

const FIRST: FirstTimes = { firstRunAt: '2026-11-01T00:00:00.000Z', plannerAt: null };

describe('allTimeWindow', () => {
  it('counts the local days from the first run to today', () => {
    expect(allTimeWindow(FIRST, NOW, WARSAW)).toEqual({
      from: '2026-11-01',
      to: '2026-11-10',
      tzOffset: WARSAW,
      unit: 'day',
    });
  });

  it('starts no earlier than the first planner turn when it came before the first run', () => {
    const turned: FirstTimes = { ...FIRST, plannerAt: '2026-10-30T10:00:00.000Z' };
    expect(allTimeWindow(turned, NOW, WARSAW).from).toBe('2026-10-30');
  });

  it('counts today as the local day of a viewer ahead of UTC', () => {
    const ist = allTimeWindow(FIRST, Date.parse('2026-11-09T19:00:00.000Z'), -330);

    expect(ist.to).toBe('2026-11-10');
  });
});
