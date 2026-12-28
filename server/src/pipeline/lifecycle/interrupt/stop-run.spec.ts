import { RunStop } from '../../../agent/run/stop';
import { RunDrives } from './drives';
import { RunningInterrupt } from './running';
import { StopInterrupt } from './stop-run';

const KEY = 'KEY-1';

/** The plain classes with fakes: the clock moves 30 s on every read, so the wait for the drive ends at once. */
function world(options: { claimed?: boolean } = {}) {
  const runStop = new RunStop();
  const drives = new RunDrives({ notify: () => undefined } as never);
  if (options.claimed) drives.claim(KEY);
  let ticks = 0;
  const clock = { now: () => (ticks += 30_000), iso: () => '2026-12-28T00:00:00.000Z' };
  const run = {
    key: KEY,
    id: 1,
    status: 'running',
    currentStep: 'implement',
    activeAttempt: 'a1',
    stepStartedAt: null,
  };
  const seenHalts: unknown[] = [];
  const sandbox = {
    stopRun: async (key: string) => {
      seenHalts.push(runStop.haltOf(key));
      // Once its containers are gone the step closes into a wait, while a drive may still hold the run.
      run.status = 'waiting';
      return 'gone';
    },
  };
  const runs = {
    findRun: async () => run,
    release: async () => undefined,
  };
  const running = new RunningInterrupt(
    runs as never,
    { putDocument: async () => undefined } as never,
    { finalize: async () => undefined } as never,
    clock,
    sandbox as never,
    { env: { STOP_GRACE_S: 10 } } as never,
    runStop,
    drives,
  );
  const stopping = new StopInterrupt(
    runs as never,
    { latestVisits: async () => new Map() } as never,
    runStop,
    drives,
    running,
    () => null,
  );
  return { stopping, running, runStop, seenHalts };
}

describe('StopInterrupt and RunningInterrupt', () => {
  it('a Stop with a name is recorded on the halt while the step is interrupted', async () => {
    const { stopping, seenHalts } = world();
    await stopping.stop(KEY, 'ana');
    expect(seenHalts[0]).toEqual({ stop: { by: 'ana' } });
  });

  it('an interrupt without a Stop records no Stop on the halt', async () => {
    const { running, seenHalts } = world();
    await running.stopRunning(KEY, { key: KEY, status: 'running', currentStep: 'implement' } as never);
    expect(seenHalts[0]).toEqual({ stop: null });
  });

  it('a Stop whose drive is still claimed leaves the run halted', async () => {
    const { stopping, runStop } = world({ claimed: true });
    const result = await stopping.stop(KEY, 'ana');
    expect(result).toEqual({ exitCode: 0, message: `${KEY} stopped` });
    expect(runStop.halted(KEY)).toBe(true);
  });
});
