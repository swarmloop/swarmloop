import { readIfPresent } from '../files/read-if-present';
import { runLogPath } from './run-logs';

/** A name part holds no separator, so the file stays in its folder whatever the caller passed. */
const SAFE_PART = /^[\w.-]*$/;

/** The full output of one check command of one visit of a step. A command's file is never shared or overwritten. */
export function checkOutputPath(root: string, key: string, step: string, attemptId: string, index: number): string {
  if (!SAFE_PART.test(step) || !SAFE_PART.test(attemptId)) {
    throw new Error('check output name is invalid');
  }
  if (!Number.isInteger(index) || index < 0) {
    throw new Error('check output name is invalid');
  }
  return runLogPath(root, key, `${step}-${attemptId}-command-${index}`);
}

/** What the command wrote, in the run's log folder. Null when no file exists. */
export function readCheckOutput(
  root: string,
  key: string,
  step: string,
  attemptId: string,
  index: number,
): Promise<string | null> {
  return readIfPresent(checkOutputPath(root, key, step, attemptId, index));
}
