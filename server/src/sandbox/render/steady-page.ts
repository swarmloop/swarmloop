/** The clock, the random seed, the time zone and the motion every page of the renderer and of the served app sees. */
export const STEADY_NOW = '2026-01-01T12:00:00.000Z';
export const STEADY_SEED = '1';
export const STEADY_TIMEZONE = 'UTC';

export const steadyContextOptions = { reducedMotion: 'reduce', timezoneId: STEADY_TIMEZONE } as const;

/** The environment of the serve command, in the shape of ShellInput.env. */
export const steadyServeEnv: { name: string; value: string }[] = [
  { name: 'SWARMLOOP_SEED', value: STEADY_SEED },
  { name: 'SWARMLOOP_NOW', value: STEADY_NOW },
  { name: 'TZ', value: STEADY_TIMEZONE },
];

/** The part of a browser context that makeSteady uses. */
interface SteadyContext {
  clock: { install(options: { time: string }): Promise<unknown> };
  addInitScript(script: string): Promise<unknown>;
}

/** Replaces Math.random with a PRNG (mulberry32) seeded with the seed, in every page of the context. */
const RANDOM_SCRIPT = `(() => {
  let state = (${Number(STEADY_SEED)}) >>> 0;
  Math.random = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
})();`;

/** Fixes the clock and the random numbers of every page of the context. */
export async function makeSteady(context: SteadyContext): Promise<void> {
  await context.clock.install({ time: STEADY_NOW });
  await context.addInitScript(RANDOM_SCRIPT);
}
