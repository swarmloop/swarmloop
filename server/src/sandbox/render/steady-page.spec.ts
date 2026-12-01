import { runInNewContext } from 'vm';
import {
  makeSteady,
  STEADY_NOW,
  STEADY_SEED,
  STEADY_TIMEZONE,
  steadyContextOptions,
  steadyServeEnv,
} from './steady-page';

function fakeContext() {
  const seen = { clock: [] as { time: string }[], scripts: [] as string[] };
  const context = {
    clock: {
      install: (options: { time: string }) => {
        seen.clock.push(options);
        return Promise.resolve();
      },
    },
    addInitScript: (script: string) => {
      seen.scripts.push(script);
      return Promise.resolve();
    },
  };
  return { context, seen };
}

/** Runs the init script against a fake Math and draws some numbers. */
function draw(script: string, count: number): number[] {
  const fakeMath = { random: () => -1, imul: Math.imul };
  runInNewContext(script, { Math: fakeMath });
  return Array.from({ length: count }, () => fakeMath.random());
}

describe('steady page', () => {
  it('names the clock, the seed, the time zone and the context options', () => {
    expect([STEADY_NOW, STEADY_SEED, STEADY_TIMEZONE]).toEqual(['2026-01-01T12:00:00.000Z', '1', 'UTC']);
    expect(steadyContextOptions).toEqual({ reducedMotion: 'reduce', timezoneId: 'UTC' });
  });

  it('gives the serve command the seed, the clock and the time zone', () => {
    expect(steadyServeEnv).toEqual([
      { name: 'SWARMLOOP_SEED', value: '1' },
      { name: 'SWARMLOOP_NOW', value: '2026-01-01T12:00:00.000Z' },
      { name: 'TZ', value: 'UTC' },
    ]);
  });

  it('installs the clock at the steady time and adds a script that seeds Math.random', async () => {
    const { context, seen } = fakeContext();
    await makeSteady(context);
    expect(seen.clock).toEqual([{ time: STEADY_NOW }]);
    expect(seen.scripts).toHaveLength(1);
    const first = draw(seen.scripts[0] ?? '', 5);
    expect(draw(seen.scripts[0] ?? '', 5)).toEqual(first);
    expect(first.every((value) => value >= 0 && value < 1)).toBe(true);
    expect(new Set(first).size).toBe(5);
  });
});
