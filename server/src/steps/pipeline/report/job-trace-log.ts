import { writeFileSync } from 'fs';
import { runLogContainerPath, runLogPath } from '../../../core/output/run-logs';
import { wholeJobTrace } from './job-trace';
import type { Failure } from './report';

/** Saves the whole cleaned trace of a failed job in the run's log folder; returns the path the agent reads it at. */
export function saveJobTrace(root: string, key: string, attempt: string, index: number, failure: Failure): string {
  const file = runLogPath(root, key, `pipeline-${attempt}-job-${index}`);
  writeFileSync(file, wholeJobTrace(failure.trace).join('\n'));
  return runLogContainerPath(file);
}

/** Saves the whole trace of each failed job that has one, and names each file in its failure. */
export function saveFailureTraces(root: string, key: string, attempt: string, failures: Failure[]): void {
  failures.forEach((failure, index) => {
    if (!failure.check && failure.trace) {
      failure.log = saveJobTrace(root, key, attempt, index, failure);
    }
  });
}
