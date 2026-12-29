import { isHostOutage } from '../../../core/errors/swarmloop-error';
import { haltSignal } from '../../../core/runtime/halt-scope';
import type { CodeHost } from '../../../integrations/code-host/code-host';

/** A run the host can re-run: the project it belongs to and its id on the host. */
interface FailedRun {
  project: string;
  id: number;
}

/** A run the host accepted a re-run of, with the attempt that request started. */
export interface StartedAttempt extends FailedRun {
  attempt: number;
}

/**
 * Asks the host to re-run the failed and never-started jobs of each run. Returns one error text per run it refused, and the
 * attempt each accepted request started.
 */
export async function rerunJobs(
  host: Pick<CodeHost, 'rerunFailedJobs'>,
  runs: FailedRun[],
): Promise<{ refused: string[]; started: StartedAttempt[] }> {
  const refused: string[] = [];
  const started: StartedAttempt[] = [];
  for (const item of runs) {
    try {
      const { attempt } = await host.rerunFailedJobs(item.project, item.id);
      started.push({ project: item.project, id: item.id, attempt });
    } catch (error) {
      haltSignal()?.throwIfAborted();
      if (isHostOutage(error)) {
        throw error;
      }
      refused.push(`${item.project}: ${error instanceof Error ? error.message : 're-run failed'}`);
    }
  }
  return { refused, started };
}
