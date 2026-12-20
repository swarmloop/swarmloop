import { isHostOutage } from '../../../core/errors/swarmloop-error';
import type { CodeHost } from '../../../integrations/code-host/code-host';

/** A run the host can re-run: the project it belongs to and its id on the host. */
interface FailedRun {
  project: string;
  id: number;
}

/** Asks the host to re-run the failed and never-started jobs of each run. Returns one error text per run it refused. */
export async function rerunJobs(host: Pick<CodeHost, 'rerunFailedJobs'>, runs: FailedRun[]): Promise<string[]> {
  const errors: string[] = [];
  for (const item of runs) {
    try {
      await host.rerunFailedJobs(item.project, item.id);
    } catch (error) {
      if (isHostOutage(error)) {
        throw error;
      }
      errors.push(`${item.project}: ${error instanceof Error ? error.message : 're-run failed'}`);
    }
  }
  return errors;
}
