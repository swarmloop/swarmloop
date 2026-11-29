import type { PipelineService } from '../../pipeline/pipeline.service';

/**
 * The parent run keeps its real launcher. Any other key (a subtask) is recorded and answers as started, so a spec
 * decides how far that run goes. The keys are pushed to `launched`, in order.
 */
export function holdDetachedStarts(pipeline: PipelineService, parentKey: string, launched: string[]): void {
  const original = pipeline.startDetached.bind(pipeline);
  jest.spyOn(pipeline, 'startDetached').mockImplementation((key, ...rest) => {
    if (key === parentKey) return original(key, ...rest);
    launched.push(key);
    return Promise.resolve({ exitCode: 0, message: `${key} started` });
  });
}

/** A sandbox a spec switches after the app is built: it answers like a gone container, or does not answer at all. */
export class FakeSandbox {
  private silentForMs = 0;
  private left: { attemptId: string; lost: boolean }[] = [];

  get silent(): boolean {
    return this.silentForMs > 0;
  }

  /** Docker does not answer until `ms` of time have passed. */
  goSilent(ms: number): void {
    this.silentForMs = ms;
  }

  /** Time passes: a silent docker answers again once its time is over. */
  elapse(ms: number): void {
    this.silentForMs = Math.max(0, this.silentForMs - ms);
  }

  /** A container of the attempt that a dead process left running. `lost` is one whose result the server cannot read. */
  leave(attemptId: string, { lost }: { lost: boolean }): void {
    this.left.push({ attemptId, lost });
  }

  /** The calls for `createTestApp({ sandbox })`. Bound, so the same sandbox serves an app after a restart. */
  readonly calls = {
    stopRun: (): Promise<'gone' | 'unknown'> => Promise.resolve(this.silent ? 'unknown' : 'gone'),
    attemptRunning: (attemptId: string): Promise<boolean | null> =>
      Promise.resolve(this.silent ? null : this.left.some((item) => item.attemptId === attemptId)),
    attemptAwaited: (attemptId: string): Promise<boolean | null> =>
      Promise.resolve(this.silent ? null : this.left.some((item) => item.attemptId === attemptId && !item.lost)),
    killAttempt: (attemptId: string): Promise<boolean> => {
      this.left = this.left.filter((item) => item.attemptId !== attemptId);
      return Promise.resolve(true);
    },
    dockerAnswers: (): Promise<boolean> => Promise.resolve(!this.silent),
    pruneDocker: (): Promise<void> => Promise.resolve(),
    dockerUsage: (): Promise<string> => Promise.resolve('nothing'),
  };
}
