import { FakeClock } from '../fake-clock.spec-helpers';
import { PhaseTimes, SLOW_MS } from './phase-times';

describe('PhaseTimes', () => {
  it('adds the milliseconds a work took to its phase', async () => {
    const clock = new FakeClock();
    const phases = new PhaseTimes(clock);
    const result = await phases.time('wait log', async () => {
      clock.advance(30);
      return 'done';
    });
    expect(result).toBe('done');
    expect(phases.line()).toBe('wait log 30 ms');
  });

  it('adds the time of a work that throws', async () => {
    const clock = new FakeClock();
    const phases = new PhaseTimes(clock);
    await expect(
      phases.time('spend', async () => {
        clock.advance(7);
        throw new Error('broken');
      }),
    ).rejects.toThrow('broken');
    expect(phases.line()).toBe('spend 7 ms');
  });

  it('sums a repeated name and keeps the order of first use', async () => {
    const clock = new FakeClock();
    const phases = new PhaseTimes(clock);
    await phases.time('b', async () => clock.advance(1));
    await phases.time('a', async () => clock.advance(2));
    await phases.time('b', async () => clock.advance(4));
    phases.add('a', 10);
    expect(phases.line()).toBe('b 5 ms, a 12 ms');
  });

  it('reads the time since it was built, with an empty line before any phase', () => {
    const clock = new FakeClock();
    const phases = new PhaseTimes(clock);
    clock.advance(SLOW_MS + 1);
    expect(phases.took()).toBe(SLOW_MS + 1);
    expect(phases.line()).toBe('');
  });
});
