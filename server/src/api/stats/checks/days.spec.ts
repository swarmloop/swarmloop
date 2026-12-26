import type { PeriodRun } from '../../../history/checks-figures/period-reads';
import { daysOf } from './days';

const NOW = Date.parse('2026-12-23T01:30:00.000Z');
const run = (id: number, doneAt: string, checksMs: number, ciMs: number): PeriodRun => ({ id, doneAt, checksMs, ciMs });

describe('daysOf', () => {
  const runs = [
    run(1, '2026-12-23T00:10:00.000Z', 60_000, 120_000),
    run(2, '2026-12-22T22:00:00.000Z', 120_000, 240_000),
    run(3, '2026-12-22T23:30:00.000Z', 180_000, 360_000),
    run(4, '2026-12-19T12:00:00.000Z', 90_000, 100_000),
  ];

  it('gives the 7 days oldest first and today last, in the time zone of the viewer', () => {
    // UTC: 01:30 on the 23rd is still the 22nd at UTC-3 (offset 180 minutes).
    const days = daysOf(runs, NOW, 180);
    expect(days.map((entry) => entry.day)).toEqual([
      '2026-12-16',
      '2026-12-17',
      '2026-12-18',
      '2026-12-19',
      '2026-12-20',
      '2026-12-21',
      '2026-12-22',
    ]);
  });

  it('puts a run on the local day it finished, so a zone moves it across midnight, with null for a day without runs', () => {
    const utc = daysOf(runs, NOW, 0);
    expect(utc[6]).toEqual({ day: '2026-12-23', checksMs: 60_000, ciMs: 120_000 });
    expect(utc[5]).toEqual({ day: '2026-12-22', checksMs: 150_000, ciMs: 300_000 });
    expect(utc[4]).toEqual({ day: '2026-12-21', checksMs: null, ciMs: null });
    const behind = daysOf(runs, NOW, 180);
    expect(behind[6]).toEqual({ day: '2026-12-22', checksMs: 120_000, ciMs: 240_000 });
    expect(behind[5].checksMs).toBeNull();
  });
});
