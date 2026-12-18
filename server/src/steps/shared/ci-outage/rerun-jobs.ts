import { FetchFailed, isHostOutage, type HttpCallDraft } from '../../../core/errors/swarmloop-error';
import type { CodeHost } from '../../../integrations/code-host/code-host';

/** A run the host can re-run: the project it belongs to and its id on the host. */
interface FailedRun {
  project: string;
  id: number;
}

/** Keeps the http calls of a failed host read, so that they show in the run's record. */
export function noteCalls(error: unknown, calls: HttpCallDraft[]): void {
  if (error instanceof FetchFailed) {
    calls.push(...error.httpCalls);
  }
}

/** Asks the host to re-run the failed and never-started jobs of each run. Returns one error text per run it refused. */
export async function rerunJobs(
  host: Pick<CodeHost, 'rerunFailedJobs'>,
  runs: FailedRun[],
  calls: HttpCallDraft[],
): Promise<string[]> {
  const errors: string[] = [];
  for (const item of runs) {
    try {
      calls.push(...(await host.rerunFailedJobs(item.project, item.id)).httpCalls);
    } catch (error) {
      if (isHostOutage(error)) {
        throw error;
      }
      noteCalls(error, calls);
      errors.push(`${item.project}: ${error instanceof Error ? error.message : 're-run failed'}`);
    }
  }
  return errors;
}
