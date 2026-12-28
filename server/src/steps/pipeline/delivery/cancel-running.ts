import { delay } from '../../../core/runtime/delay';
import type { AwakeTime } from '../../../core/runtime/awake-time';
import type { SwarmloopEnv } from '../../../config/env/env';
import type { CodeHost } from '../../../integrations/code-host/code-host';
import { isHostOutage } from '../../../core/errors/swarmloop-error';
import { StepStopped } from '../../../agent/run/step-stopped';
import { cancelErrorNote, externalWork, isRunning, runRows, type Seen } from '../report/report';

type LoadSeen = (jobs?: boolean) => Promise<Seen[]>;

/** Cancels the runs still going after the wait, then waits for them to stop; a halt of the run ends that wait stopped. */
export async function cancelRunning(input: {
  seen: Seen[];
  env: SwarmloopEnv;
  host: CodeHost;
  load: LoadSeen;
  awakeTime: () => AwakeTime;
  signal: AbortSignal;
}): Promise<{ seen: Seen[]; note: string; traces: boolean }> {
  const { seen, env, host, load } = input;
  const minutes = Math.round(env.PIPELINE_TIMEOUT_MS / 60000);
  const running = runRows(seen, isRunning);
  const errors: string[] = [];
  for (const item of running) {
    try {
      await host.cancelPipeline(item.project, item.id);
    } catch (error) {
      if (isHostOutage(error)) {
        throw error;
      }
      if (input.signal.aborted) throw new StepStopped(externalWork(seen));
      const message = error instanceof Error ? error.message : 'cancel failed';
      errors.push(`${item.project}: ${message}`);
    }
  }
  if (errors.length > 0) {
    let rows = running;
    try {
      const named = await load();
      rows = running.map((item) => {
        return runRows(named, isRunning).find((row) => row.project === item.project && row.id === item.id) ?? item;
      });
    } catch (error) {
      if (isHostOutage(error)) {
        throw error;
      }
      if (input.signal.aborted) throw new StepStopped(externalWork(seen));
    }
    return { seen, note: cancelErrorNote(rows, errors), traces: false };
  }
  const awake = input.awakeTime();
  let current = seen;
  while (awake.elapsedMs() < env.PIPELINE_START_TIMEOUT_MS && runRows(current, isRunning).length > 0) {
    const pause = Math.min(env.TICK_MS, env.PIPELINE_START_TIMEOUT_MS - awake.elapsedMs());
    if (pause <= 0) {
      break;
    }
    await delay(pause, input.signal).catch(() => {
      throw new StepStopped(externalWork(current));
    });
    current = await awake.run(() => load(false));
  }
  return {
    seen: current,
    note: `It was still running after ${minutes} minutes and swarmloop canceled it`,
    traces: true,
  };
}
