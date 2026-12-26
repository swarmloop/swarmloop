import { keptNeed, STARTING_NEEDS, workKeyId } from './kept-needs';
import type { WorkKey } from './kept-needs';

const GB = 1024 ** 3;
const AGENT: WorkKey = { repository: 'repo', kind: 'agent', name: 'implement' };

describe('keptNeed', () => {
  it('takes the value 9 of 10 of 20 peaks stay under', () => {
    const peaks = Array.from({ length: 20 }, (_, index) => (index + 1) * 100);
    expect(keptNeed(peaks, undefined, AGENT, true).memoryBytes).toBe(1800);
  });

  it('takes the 9th of 10 peaks and the only one of 1', () => {
    expect(
      keptNeed(
        Array.from({ length: 10 }, (_, index) => (index + 1) * 10),
        [],
        AGENT,
        true,
      ).memoryBytes,
    ).toBe(90);
    expect(keptNeed([42], [], AGENT, true).memoryBytes).toBe(42);
  });

  it('gives the same value for peaks in any order', () => {
    expect(keptNeed([300, 100, 200], [], AGENT, true).memoryBytes).toBe(
      keptNeed([100, 200, 300], [], AGENT, true).memoryBytes,
    );
  });

  it('gives the mean CPU in cores', () => {
    expect(keptNeed([1], [50, 100, 150], AGENT, true).cpus).toBe(1);
    expect(keptNeed([1], [30, 60, 30], AGENT, true).cpus).toBeCloseTo(0.4);
  });

  it('gives each kind its starting value', () => {
    expect(keptNeed([], undefined, AGENT, true)).toEqual({ memoryBytes: 3 * GB, cpus: 1 });
    expect(keptNeed([], undefined, AGENT, false)).toEqual({ memoryBytes: 0.3 * GB, cpus: 1 });
    expect(keptNeed([], undefined, { ...AGENT, kind: 'check' }, false).memoryBytes).toBe(2 * GB);
    expect(keptNeed([], undefined, { ...AGENT, kind: 'setup' }, false).memoryBytes).toBe(1.5 * GB);
    expect(keptNeed([], undefined, { ...AGENT, kind: 'service' }, false)).toEqual(STARTING_NEEDS.service);
    expect(STARTING_NEEDS.service).toEqual({ memoryBytes: GB, cpus: 1 });
  });

  it('keeps the starting CPU when only peaks are kept', () => {
    expect(keptNeed([500], [], AGENT, true)).toEqual({ memoryBytes: 500, cpus: 1 });
  });
});

describe('workKeyId', () => {
  it('tells keys apart by repository, kind and name', () => {
    const ids = [
      workKeyId(AGENT),
      workKeyId({ ...AGENT, kind: 'check' }),
      workKeyId({ ...AGENT, name: 'plan' }),
      workKeyId({ ...AGENT, repository: 'other' }),
    ];
    expect(new Set(ids).size).toBe(4);
  });
});
