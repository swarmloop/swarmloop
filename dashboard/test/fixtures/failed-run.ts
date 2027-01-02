/** The run the `run-failed` page draws: a pipeline that failed with fifteen jobs, and a log of about 50 KB. */

/** The key of the failed run the fixture API answers. */
export const FAILED_RUN_KEY = 'run-failed';

/** Fifteen failed jobs; their names run up to 60 characters. */
const FAILED_JOBS: string[] = Array.from({ length: 15 }, (_, index) =>
  `server test ${String(index + 1).padStart(2, '0')} of the whole suite under the seed ${index * 7919}`.slice(0, 60),
);

/** The one line the run stores as its reason: the failed jobs and their count. */
export const FAILED_LINE = `pipeline step failed: pipeline already failed for this commit: ${FAILED_JOBS.length} jobs failed: ${FAILED_JOBS.join(', ')}`;

const TESTS = [
  'runs api shows the stored failure instead of the status word when a visit of the step was stopped before its end',
  'a run its planner holds keeps the sentence of a failed run and says who acts next, whatever its code says',
];

/** The pipeline log: the head the server writes, then the trace of each job; two of them name a failed test. */
export function failedLog(): string {
  const blocks = FAILED_JOBS.map((name, index) => {
    const lines = Array.from({ length: 40 }, (_, line) => `  ${name} log line ${line + 1}: checked ${line * 3} files`);
    const failed =
      index < TESTS.length ? [`FAIL ${TESTS[index]}`, `  at Object.<anonymous> (src/${index}.spec.ts:12:5)`] : [];
    return [`project: swarmloop`, `pipeline: 9`, `job: ${name}`, `stage: test`, '', ...failed, ...lines].join('\n');
  });
  return `result: fail\n${blocks.join('\n\n')}\n`;
}

/** The lines of the log the page leaves out: the whole log less the line shown. */
export const FAILED_LEFT_OUT = failedLog().trim().split('\n').length - 1;
