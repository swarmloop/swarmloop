import { untilHalted } from '../../core/errors/halted-runs';
import { delay } from '../../core/runtime/delay';
import { StepStopped } from './step-stopped';
import { RunStop } from './stop';

describe('RunStop', () => {
  it('tells its listeners the key of a run it halts', () => {
    const runStop = new RunStop();
    const told: string[] = [];
    runStop.onHalted((key) => told.push(key));
    runStop.halt('r1');
    expect(told).toEqual(['r1']);
    expect(runStop.halted('r1')).toBe(true);
  });

  it('aborts the signal of a halted run with a StepStopped', () => {
    const runStop = new RunStop();
    const signal = runStop.signal('r1');
    runStop.halt('r1');
    expect(signal.aborted).toBe(true);
    expect(signal.reason).toBeInstanceOf(StepStopped);
  });

  it('keeps the Stop with its name when a later halt gives none', () => {
    const runStop = new RunStop();
    runStop.halt('r1', { by: 'ana' });
    runStop.halt('r1');
    expect(runStop.haltOf('r1')).toEqual({ stop: { by: 'ana' } });
  });

  it('reports no halt for a run that is only signalled', () => {
    const runStop = new RunStop();
    runStop.signal('r1');
    expect(runStop.halted('r1')).toBe(false);
    expect(runStop.haltOf('r1')).toBeNull();
  });

  it('clear resets the halt, and the next signal of the run is fresh', () => {
    const runStop = new RunStop();
    runStop.halt('r1', { by: 'ana' });
    runStop.clear('r1');
    expect(runStop.halted('r1')).toBe(false);
    expect(runStop.haltOf('r1')).toBeNull();
    expect(runStop.signal('r1').aborted).toBe(false);
  });

  it('a signal taken before clear of a run never halted still aborts on a later halt', () => {
    const runStop = new RunStop();
    const signal = runStop.signal('r1');
    runStop.clear('r1');
    runStop.halt('r1');
    expect(signal.aborted).toBe(true);
  });

  it('untilHalted rejects with the halt while the shared promise stays pending, and that promise still resolves', async () => {
    const runStop = new RunStop();
    let finish: (value: string) => void = () => undefined;
    const shared = new Promise<string>((resolve) => {
      finish = resolve;
    });
    const waiting = untilHalted(shared, runStop.signal('r1'));
    runStop.halt('r1');
    await expect(waiting).rejects.toBeInstanceOf(StepStopped);
    expect(await Promise.race([shared.then(() => 'resolved'), Promise.resolve('pending')])).toBe('pending');
    finish('done');
    await expect(shared).resolves.toBe('done');
  });

  it('a halt ends a delay with the StepStopped and leaves no timer pending', async () => {
    jest.useFakeTimers();
    try {
      const runStop = new RunStop();
      const waiting = delay(60_000, runStop.signal('r1'));
      runStop.halt('r1');
      await expect(waiting).rejects.toBeInstanceOf(StepStopped);
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });
});
