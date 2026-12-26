import type { PeriodCheck, PeriodJob, PeriodRun } from '../../../history/checks-figures/period-reads';
import { checksOf, ciJobsOf, timeOf } from './periods';

const NOW = Date.parse('2026-12-23T12:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const ago = (hours: number): string => new Date(NOW - hours * HOUR).toISOString();

const run = (id: number, hours: number, checksMs = 0, ciMs = 0): PeriodRun => ({
  id,
  doneAt: ago(hours),
  checksMs,
  ciMs,
});

/** A check row that waited `waitMs` and ran for `ranMs`. */
function check(runId: number, name: string, ranMs: number, waitMs = 0, status = 'passed'): PeriodCheck {
  return {
    runId,
    name,
    command: `npm run ${name}`,
    status,
    queuedAt: '2026-12-23T10:00:00.000Z',
    startedAt: new Date(Date.parse('2026-12-23T10:00:00.000Z') + waitMs).toISOString(),
    endedAt: new Date(Date.parse('2026-12-23T10:00:00.000Z') + waitMs + ranMs).toISOString(),
  };
}

const job = (runId: number, name: string, durationMs: number): PeriodJob => ({ runId, name, durationMs });

describe('timeOf', () => {
  it('gives the median and the count of the runs that finished in each period', () => {
    const runs = [run(1, 2, 60_000, 300_000), run(2, 5, 120_000, 600_000), run(3, 50, 600_000, 900_000)];
    expect(timeOf(runs, NOW)).toEqual({
      day: { runs: 2, checksMs: 90_000, ciMs: 450_000 },
      week: { runs: 3, checksMs: 120_000, ciMs: 600_000 },
    });
  });

  it('counts a run that finished exactly 24 hours ago in the day, and gives null for a period with no run', () => {
    const { day } = timeOf([run(1, 24, 1000, 2000), run(2, 25, 1000, 2000)], NOW);
    expect(day.runs).toBe(1);
    expect(timeOf([], NOW).day).toEqual({ runs: 0, checksMs: null, ciMs: null });
  });
});

describe('checksOf', () => {
  const runs = [run(1, 2), run(2, 3), run(3, 50), run(4, 60)];

  it('groups rows by name, two commands of one name together, and measures running, waiting and failures', () => {
    const rows = [
      check(1, 'test', 60_000, 10_000),
      check(2, 'test', 120_000, 30_000, 'failed'),
      check(3, 'test', 300_000, 20_000),
    ];
    const [line] = checksOf(runs, rows, NOW);
    expect(line.name).toBe('test');
    expect(line.day).toEqual({ runs: 2, runningMs: 90_000, waitingMs: 20_000, failedPct: 50 });
    expect(line.week).toEqual({ runs: 3, runningMs: 120_000, waitingMs: 20_000, failedPct: 100 / 3 });
  });

  it('names a row with no name by its command and leaves out rows that did not finish', () => {
    const rows = [{ ...check(1, 'x', 1000), name: null, command: 'knip' }, check(1, 'lint', 1000, 0, 'skipped')];
    expect(checksOf(runs, rows, NOW).map((line) => line.name)).toEqual(['knip']);
  });

  it('counts a negative wait as none', () => {
    const backwards = { ...check(1, 'test', 1000), queuedAt: '2026-12-23T10:00:05.000Z' };
    expect(checksOf(runs, [backwards], NOW)[0].day.waitingMs).toBe(0);
  });

  it('sorts by the 24-hour running median, longest first, with the 7-day one for a check that did not run in the 24 hours', () => {
    const rows = [
      check(1, 'quick', 10_000),
      check(1, 'slow', 100_000),
      check(3, 'idle', 500_000),
      check(4, 'idle', 500_000),
      check(3, 'middle', 50_000),
    ];
    expect(checksOf(runs, rows, NOW).map((line) => line.name)).toEqual(['idle', 'slow', 'middle', 'quick']);
  });

  describe('the warn rule', () => {
    /** The runs: 1 finished lately, 2 earlier in the week. */
    const week = [run(1, 2), run(2, 60)];
    const warnOf = (day: PeriodCheck[], older: PeriodCheck[]) => checksOf(week, [...day, ...older], NOW)[0].warn;
    const many = (count: number, make: (index: number) => PeriodCheck) =>
      Array.from({ length: count }, (_, i) => make(i));

    // One day row among nine older ones: the 7-day median is the older value whichever side the day row falls on.
    const running = (day: number, older: number) =>
      warnOf(
        [check(1, 'test', day)],
        many(9, () => check(2, 'test', older)),
      ).running;
    const waiting = (day: number, older: number) =>
      warnOf(
        [check(1, 'test', 1000, day)],
        many(9, () => check(2, 'test', 1000, older)),
      ).waiting;

    it('marks running at 1.5 times the 7-day median, and not just under', () => {
      expect(running(90_000, 60_000)).toBe(true);
      expect(running(89_999, 60_000)).toBe(false);
    });

    it('marks running only 30 s over the 7-day median, though the ratio is met', () => {
      expect(running(40_000, 10_000)).toBe(true);
      expect(running(39_999, 10_000)).toBe(false);
    });

    it('marks waiting at 1.5 times the 7-day median and 60 s over, and not just under either', () => {
      expect(waiting(180_000, 120_000)).toBe(true);
      expect(waiting(179_999, 120_000)).toBe(false);
      expect(waiting(80_000, 20_000)).toBe(true);
      expect(waiting(79_999, 20_000)).toBe(false);
    });

    /** Ten rows of the day, `failed` of them failed, and a hundred of the week with `olderFailed` of its ninety failed. */
    const failures = (failed: number, olderFailed: number) =>
      warnOf(
        many(10, (i) => check(1, 'test', 1000, 0, i < failed ? 'failed' : 'passed')),
        many(90, (i) => check(2, 'test', 1000, 0, i < olderFailed ? 'failed' : 'passed')),
      ).failures;

    it('marks failures at 1.5 times the 7-day share and 10 points over, and not just under either', () => {
      expect(failures(6, 34)).toBe(true); // 60 % against 40 %
      expect(failures(6, 35)).toBe(false); // 60 % against 41 %
      expect(failures(2, 8)).toBe(true); // 20 % against 10 %
      expect(failures(2, 9)).toBe(false); // 20 % against 11 %
    });

    it('marks nothing for a check that has no 24-hour figure', () => {
      expect(warnOf([], [check(2, 'test', 1000)])).toEqual({ running: false, waiting: false, failures: false });
    });
  });
});

describe('ciJobsOf', () => {
  const runs = [run(1, 2), run(2, 60)];

  it('gives each job its median in both periods, longest first, falling back to the 7-day one', () => {
    const jobs = [job(1, 'build', 120_000), job(2, 'build', 120_000), job(1, 'test', 300_000), job(2, 'e2e', 900_000)];
    expect(ciJobsOf(runs, jobs, NOW)).toEqual({
      listed: [
        { name: 'e2e', dayMs: null, weekMs: 900_000 },
        { name: 'test', dayMs: 300_000, weekMs: 300_000 },
        { name: 'build', dayMs: 120_000, weekMs: 120_000 },
      ],
      underMinute: 0,
    });
  });

  it('counts a job under a minute in both periods and does not list it, and lists one that is a minute in one', () => {
    const jobs = [job(1, 'lint', 59_999), job(2, 'lint', 59_999), job(1, 'types', 60_000), job(2, 'types', 1000)];
    const { listed, underMinute } = ciJobsOf(runs, jobs, NOW);
    expect(listed.map((line) => line.name)).toEqual(['types']);
    expect(underMinute).toBe(1);
  });
});
