const STAMP = '2026-12-18T23:41:07.1234567Z';

/** The name of the test that the recorded log's jest summary lists as failing. */
export const RECORDED_FAILING_TEST = 'BacklogStart writes the whole log of main failed job';

/** The line a GitHub job writes when its failed step ends. */
export const RECORDED_ERROR_LINE = '##[error]Process completed with exit code 1.';

/** A line that only the PostgreSQL service container writes into the post-job phase of the recorded log. */
export const RECORDED_SERVICE_LINE = 'LOG:  database system is shut down';

/** A line that only GitHub's last clean-up writes into the recorded log. */
export const RECORDED_CLEAN_UP_LINE = 'Cleaning up orphan processes';

/**
 * A failed ci / server-test job in GitHub's raw log format: the set-up steps, the failed test step with the jest summary,
 * then the post-job phase with the service container's log, its removal and the clean-up.
 */
export function recordedGithubFailedJob(): string {
  const body = [
    '##[group]Run actions/checkout@v4',
    'with:',
    '  fetch-depth: 1',
    '##[endgroup]',
    'Syncing repository: acme/web',
    '##[group]Run npm ci --prefix server',
    'added 1204 packages in 21s',
    '##[endgroup]',
    '##[group]Run npm test --prefix server',
    '> server@1.0.0 test',
    'PASS src/steps/pipeline/report/job-trace.spec.ts',
    'FAIL src/api/backlogs/backlog-start.spec.ts',
    `  ● ${RECORDED_FAILING_TEST}`,
    '    expect(received).toContain(expected)',
    'Summary of all failing tests',
    `  ● ${RECORDED_FAILING_TEST}`,
    'Tests:       1 failed, 3012 passed, 3013 total',
    RECORDED_ERROR_LINE,
    'Post job cleanup.',
    '##[group]Print service container logs: 7f3a1c0d9b2e_postgres_5432',
    '##[command]/usr/bin/docker logs --details 7f3a1c0d9b2e',
    'LOG:  received fast shutdown request',
    RECORDED_SERVICE_LINE,
    '##[endgroup]',
    'Stop and remove container: 7f3a1c0d9b2e_postgres_5432',
    '##[command]/usr/bin/docker rm --force 7f3a1c0d9b2e',
    RECORDED_CLEAN_UP_LINE,
  ];
  return body.map((line) => `${STAMP} ${line}`).join('\n');
}
