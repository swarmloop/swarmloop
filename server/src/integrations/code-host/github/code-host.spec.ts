import { isHostOutage, type HostUnavailable } from '../../../core/errors/swarmloop-error';
import { instantBackoff } from '../../instant-backoff.spec-helpers';
import { TOKEN, mockFetch, service } from './code-host.spec-helpers';

/** The check runs and commit statuses of a commit that has none. */
const QUIET = [{ check_runs: [] }, { statuses: [] }];

describe('github host', () => {
  const original = global.fetch;

  beforeEach(() => {
    instantBackoff();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    global.fetch = original;
  });

  it('reads a failed actions run and the job log', async () => {
    const seen = mockFetch([
      {
        workflow_runs: [
          {
            id: 9,
            event: 'push',
            head_sha: 'abc',
            status: 'completed',
            conclusion: 'failure',
            html_url: 'https://github.com/acme/demo/actions/runs/9',
          },
        ],
      },
      {
        jobs: [
          { id: 4, name: 'test', conclusion: 'failure' },
          { id: 5, name: 'lint', conclusion: 'success' },
        ],
      },
      ...QUIET,
      'assertion failed',
    ]);
    const host = service();
    const pipeline = await host.readBranchPipeline({ project: 'acme/demo', ref: 'feature/PROJ-1-ship', sha: 'abc' });
    const jobs = [{ id: 4, name: 'test', stage: '', status: 'failed', allowFailure: false }];
    const url = 'https://github.com/acme/demo/actions/runs/9';
    expect(pipeline.snapshot).toEqual({
      id: 9,
      status: 'failed',
      url,
      jobs,
      runs: [{ id: 9, status: 'failed', url, jobs }],
      checks: [],
    });
    const trace = await host.readJobTrace('acme/demo', 4);
    expect(trace.trace).toBe('assertion failed');
    expect(seen[4]?.url).toBe('https://api.github.com/repos/acme/demo/actions/jobs/4/logs');
  });

  it('cancels an actions run', async () => {
    const seen = mockFetch([{}]);
    await service().cancelPipeline('acme/demo', 9);
    expect(seen[0]?.method).toBe('POST');
    expect(seen[0]?.url).toBe('https://api.github.com/repos/acme/demo/actions/runs/9/cancel');
  });

  it('re-runs the failed jobs of an actions run', async () => {
    const seen = mockFetch([{ run_attempt: 1 }, {}]);
    await expect(service().rerunFailedJobs('acme/demo', 9)).resolves.toEqual({ attempt: 2 });
    expect(seen[1]?.method).toBe('POST');
    expect(seen[1]?.url).toBe('https://api.github.com/repos/acme/demo/actions/runs/9/rerun-failed-jobs');
  });

  it('reads the attempt of an actions run', async () => {
    mockFetch([
      {
        workflow_runs: [
          { id: 9, event: 'push', head_sha: 'abc', status: 'completed', conclusion: 'failure', run_attempt: 2 },
        ],
      },
      { jobs: [] },
      ...QUIET,
    ]);
    const pipeline = await service().readBranchPipeline({
      project: 'acme/demo',
      ref: 'feature/PROJ-1-ship',
      sha: 'abc',
    });
    expect(pipeline.snapshot?.runs[0]?.attempt).toBe(2);
  });

  it('reads the annotations of the check runs of a run', async () => {
    const seen = mockFetch([
      { check_suite_id: 33 },
      { check_runs: [{ id: 71 }, { id: 72 }] },
      [{ message: 'The job was not started because your account has reached its spending limit.' }],
      [],
    ]);
    const result = await service().readRunNotes('acme/demo', 9);
    expect(result.notes).toBe('The job was not started because your account has reached its spending limit.');
    expect(seen[1]?.url).toBe('https://api.github.com/repos/acme/demo/check-suites/33/check-runs');
    expect(seen[2]?.url).toBe('https://api.github.com/repos/acme/demo/check-runs/71/annotations');
  });

  it('falls back to the message of the run when there are no annotations', async () => {
    mockFetch([{ check_suite_id: 33, message: 'startup failure' }, { check_runs: [] }]);
    expect((await service().readRunNotes('acme/demo', 9)).notes).toBe('startup failure');
  });

  it('keeps timed out, cancelled, startup failure and queued jobs under their own status', async () => {
    mockFetch([
      { workflow_runs: [{ id: 9, event: 'push', head_sha: 'abc', status: 'completed', conclusion: 'failure' }] },
      {
        jobs: [
          { id: 1, name: 'a', status: 'completed', conclusion: 'timed_out' },
          { id: 2, name: 'b', status: 'completed', conclusion: 'startup_failure' },
          { id: 3, name: 'c', status: 'queued', conclusion: null },
          { id: 4, name: 'd', status: 'completed', conclusion: 'failure' },
        ],
      },
      ...QUIET,
    ]);
    const pipeline = await service().readBranchPipeline({
      project: 'acme/demo',
      ref: 'feature/PROJ-1-ship',
      sha: 'abc',
    });
    expect(pipeline.snapshot?.jobs.map((job) => job.status)).toEqual([
      'timed_out',
      'startup_failure',
      'queued',
      'failed',
    ]);
  });

  it('says whether a failed job failed before a step of the project ran', async () => {
    const step = (number: number, name: string, conclusion: string) => ({ number, name, conclusion });
    mockFetch([
      { workflow_runs: [{ id: 9, event: 'push', head_sha: 'abc', status: 'completed', conclusion: 'failure' }] },
      {
        jobs: [
          {
            id: 1,
            name: 'checkout fails',
            status: 'completed',
            conclusion: 'failure',
            steps: [step(1, 'Set up job', 'success'), step(2, 'Run actions/checkout@v4', 'failure')],
          },
          {
            id: 2,
            name: 'test fails',
            status: 'completed',
            conclusion: 'failure',
            steps: [
              step(1, 'Set up job', 'success'),
              step(2, 'Run actions/checkout@v4', 'success'),
              step(3, 'Run npm test', 'failure'),
            ],
          },
          {
            id: 3,
            name: 'set-up fails',
            status: 'completed',
            conclusion: 'failure',
            steps: [step(1, 'Set up job', 'failure')],
          },
          { id: 4, name: 'no steps', status: 'completed', conclusion: 'failure', steps: [] },
          { id: 5, name: 'timed out', status: 'completed', conclusion: 'timed_out', steps: [] },
        ],
      },
      ...QUIET,
    ]);
    const pipeline = await service().readBranchPipeline({
      project: 'acme/demo',
      ref: 'feature/PROJ-1-ship',
      sha: 'abc',
    });
    expect(pipeline.snapshot?.jobs.map((job) => job.failedBeforeSteps)).toEqual([true, false, true, true, undefined]);
  });

  it('explains why a conflicting pull request cannot start CI', async () => {
    const seen = mockFetch([
      [{ number: 12, head: { ref: 'feature/task', sha: 'abc' } }],
      {
        state: 'open',
        head: { ref: 'feature/task', sha: 'abc' },
        mergeable: false,
        mergeable_state: 'dirty',
        html_url: 'https://github.com/acme/demo/pull/12',
      },
    ]);
    const result = await service().diagnoseMissingPipeline({ project: 'acme/demo', ref: 'feature/task', sha: 'abc' });
    expect(result.reason).toContain('has merge conflicts');
    expect(result.reason).toContain('Rebase');
    expect(result.code).toBe('merge-conflict');
    expect(seen[1]?.url).toBe('https://api.github.com/repos/acme/demo/pulls/12');
    expect(JSON.stringify(result)).not.toContain(TOKEN);
  });

  it('reports a closed PR instead of recommending a rebase', async () => {
    mockFetch([[{ number: 12, head: { ref: 'feature/task', sha: 'abc' } }], { state: 'closed', mergeable: false }]);
    const result = await service().diagnoseMissingPipeline({ project: 'acme/demo', ref: 'feature/task', sha: 'abc' });
    expect(result.reason).toContain('is closed');
    expect(result.reason).not.toContain('Rebase');
    expect(result.code).toBe('closed');
  });

  it('does not diagnose another commit or guess while GitHub calculates mergeability', async () => {
    mockFetch([[{ number: 12, head: { ref: 'feature/task', sha: 'old' } }]]);
    expect(
      (await service().diagnoseMissingPipeline({ project: 'acme/demo', ref: 'feature/task', sha: 'abc' })).reason,
    ).toBeNull();
    mockFetch([
      [{ number: 12, head: { ref: 'feature/task', sha: 'abc' } }],
      { state: 'open', head: { ref: 'feature/task', sha: 'new' }, mergeable: false },
    ]);
    expect(
      (await service().diagnoseMissingPipeline({ project: 'acme/demo', ref: 'feature/task', sha: 'abc' })).code,
    ).toBeUndefined();
    mockFetch([
      [{ number: 12, head: { ref: 'feature/task', sha: 'abc' } }],
      { state: 'open', mergeable: null, mergeable_state: 'unknown' },
    ]);
    expect(
      (await service().diagnoseMissingPipeline({ project: 'acme/demo', ref: 'feature/task', sha: 'abc' })).reason,
    ).toBeNull();
  });

  it('lists a cancelled job on a canceled run and reads its log', async () => {
    const seen = mockFetch([
      {
        workflow_runs: [
          {
            id: 9,
            event: 'push',
            head_sha: 'abc',
            status: 'completed',
            conclusion: 'cancelled',
            html_url: 'https://github.com/acme/demo/actions/runs/9',
          },
        ],
      },
      {
        jobs: [
          { id: 4, name: 'test', status: 'completed', conclusion: 'cancelled' },
          { id: 5, name: 'lint', conclusion: 'success' },
        ],
      },
      ...QUIET,
      'canceled before the tests',
    ]);
    const host = service();
    const pipeline = await host.readBranchPipeline({ project: 'acme/demo', ref: 'feature/PROJ-1-ship', sha: 'abc' });
    expect(pipeline.snapshot?.status).toBe('canceled');
    expect(pipeline.snapshot?.jobs).toEqual([
      { id: 4, name: 'test', stage: '', status: 'canceled', allowFailure: false },
    ]);
    const trace = await host.readJobTrace('acme/demo', 4);
    expect(trace.trace).toBe('canceled before the tests');
    expect(seen[4]?.url).toBe('https://api.github.com/repos/acme/demo/actions/jobs/4/logs');
  });

  it('keeps the name of an in-progress job', async () => {
    mockFetch([
      {
        workflow_runs: [
          { id: 9, event: 'push', status: 'in_progress', html_url: 'https://github.com/acme/demo/actions/runs/9' },
        ],
      },
      { jobs: [{ id: 4, name: 'test', status: 'in_progress', conclusion: null }] },
      ...QUIET,
    ]);
    const pipeline = await service().readBranchPipeline({ project: 'acme/demo', ref: 'feature/PROJ-1-ship' });
    expect(pipeline.snapshot?.status).toBe('running');
    expect(pipeline.snapshot?.jobs).toEqual([
      { id: 4, name: 'test', stage: '', status: 'in_progress', allowFailure: false },
    ]);
  });

  describe('whether a branch has a pipeline', () => {
    const ref = { project: 'acme/demo', ref: 'main', sha: 'tip' };

    it('is found by an Actions run of the branch', async () => {
      mockFetch([{ workflow_runs: [{ id: 9, event: 'push', status: 'completed', conclusion: 'success' }] }]);
      expect((await service().readBranchHasPipeline(ref)).found).toBe(true);
    });

    it('is found by a push run when a newer dynamic or schedule run is listed first', async () => {
      const seen = mockFetch([
        {
          workflow_runs: [
            { id: 11, event: 'dynamic', status: 'in_progress' },
            { id: 10, event: 'schedule', status: 'completed', conclusion: 'success' },
            { id: 9, event: 'push', status: 'completed', conclusion: 'success' },
          ],
        },
      ]);
      expect((await service().readBranchHasPipeline(ref)).found).toBe(true);
      expect(seen[0]?.url).toContain('per_page=20');
    });

    it('is not found by a run of a tag or a schedule alone', async () => {
      mockFetch([
        { workflow_runs: [{ id: 9, event: 'schedule', status: 'completed', conclusion: 'success' }] },
        { parents: [] },
      ]);
      expect((await service().readBranchHasPipeline(ref)).found).toBe(false);
    });

    it('is found by a commit status of the parent of a tip that has none yet', async () => {
      const seen = mockFetch([
        { workflow_runs: [] },
        { parents: [{ sha: 'before' }] },
        { check_runs: [] },
        { statuses: [{ id: 1, state: 'success', context: 'ci' }] },
      ]);
      expect((await service().readBranchHasPipeline(ref)).found).toBe(true);
      expect(seen[1]?.url).toContain('/commits/tip');
      expect(seen[2]?.url).toContain('/commits/before/check-runs');
    });

    it('is not found when no run and no check of the branch exists', async () => {
      mockFetch([{ workflow_runs: [] }, { parents: [{ sha: 'before' }] }, ...QUIET]);
      expect((await service().readBranchHasPipeline(ref)).found).toBe(false);
      mockFetch([{ workflow_runs: [] }, { parents: [] }]);
      expect((await service().readBranchHasPipeline(ref)).found).toBe(false);
    });
  });

  it('skips the job list while a run is still going', async () => {
    const seen = mockFetch([
      {
        workflow_runs: [
          { id: 9, event: 'push', status: 'in_progress', html_url: 'https://github.com/acme/demo/actions/runs/9' },
        ],
      },
    ]);
    const pipeline = await service().readBranchPipeline({ project: 'acme/demo', ref: 'feature/PROJ-1-ship' }, false);
    expect(pipeline.snapshot?.status).toBe('running');
    expect(pipeline.snapshot?.jobs).toEqual([]);
    expect(seen.some((call) => call.url.includes('/jobs'))).toBe(false);
  });

  it('judges a workflow by its newest run, so an old queued run of the commit is ignored', async () => {
    const seen = mockFetch([
      {
        workflow_runs: [
          {
            id: 11,
            event: 'push',
            workflow_id: 7,
            run_number: 2,
            head_sha: 'abc',
            status: 'completed',
            conclusion: 'success',
          },
          { id: 10, event: 'push', workflow_id: 7, run_number: 1, head_sha: 'abc', status: 'queued' },
        ],
      },
      { jobs: [] },
      ...QUIET,
    ]);
    const pipeline = await service().readBranchPipeline({
      project: 'acme/demo',
      ref: 'feature/PROJ-1-ship',
      sha: 'abc',
    });
    expect(pipeline.snapshot?.status).toBe('success');
    expect(pipeline.snapshot?.runs.map((run) => run.id)).toEqual([11]);
    expect(seen.some((call) => call.url.includes('/runs/10/'))).toBe(false);
  });

  it('keeps the newest run of each workflow of the commit', async () => {
    mockFetch([
      {
        workflow_runs: [
          {
            id: 21,
            event: 'push',
            workflow_id: 1,
            run_number: 5,
            head_sha: 'abc',
            status: 'completed',
            conclusion: 'success',
          },
          { id: 22, event: 'push', workflow_id: 2, run_number: 1, head_sha: 'abc', status: 'in_progress' },
          {
            id: 20,
            event: 'push',
            workflow_id: 1,
            run_number: 4,
            head_sha: 'abc',
            status: 'completed',
            conclusion: 'failure',
          },
        ],
      },
      { jobs: [] },
      { jobs: [] },
      ...QUIET,
    ]);
    const pipeline = await service().readBranchPipeline({
      project: 'acme/demo',
      ref: 'feature/PROJ-1-ship',
      sha: 'abc',
    });
    expect(pipeline.snapshot?.runs.map((run) => [run.id, run.status])).toEqual([
      [21, 'success'],
      [22, 'running'],
    ]);
  });

  it('counts the jobs of a queued run, so a run without any can be told from one that runs', async () => {
    mockFetch([{ workflow_runs: [{ id: 9, event: 'push', run_number: 1, status: 'queued' }] }, { jobs: [] }, ...QUIET]);
    const pipeline = await service().readBranchPipeline({ project: 'acme/demo', ref: 'feature/PROJ-1-ship' }, false);
    expect(pipeline.snapshot?.runs).toMatchObject([{ id: 9, status: 'running', total: 0, queued: true }]);
  });

  it('counts the jobs of a run that goes', async () => {
    const jobs = Array.from({ length: 12 }, (_, at) => ({
      id: at + 1,
      name: `job-${at + 1}`,
      status: at < 2 ? 'in_progress' : 'completed',
      conclusion: at < 2 ? null : 'success',
    }));
    mockFetch([
      { workflow_runs: [{ id: 9, event: 'push', run_number: 1, status: 'in_progress' }] },
      { jobs },
      ...QUIET,
    ]);
    const pipeline = await service().readBranchPipeline({ project: 'acme/demo', ref: 'feature/PROJ-1-ship' });
    expect(pipeline.snapshot?.runs).toMatchObject([{ id: 9, total: 12, queued: false }]);
  });

  describe('every check of the commit', () => {
    const ref = { project: 'acme/demo', ref: 'feature/PROJ-1-ship', sha: 'abc' };
    const run = (id: number, name: string, conclusion: string, extra: object = {}) => ({
      id,
      name,
      head_sha: 'abc',
      status: 'completed',
      conclusion,
      html_url: `https://github.com/acme/demo/actions/runs/${id}`,
      check_suite_id: id * 10,
      event: 'push',
      ...extra,
    });
    const checkRun = (id: number, name: string, conclusion: string, extra: object = {}) => ({
      id,
      name,
      status: 'completed',
      conclusion,
      app: { name: 'CodeQL' },
      html_url: `https://github.com/acme/demo/runs/${id}`,
      ...extra,
    });
    const scanning = (extra: object = {}) =>
      checkRun(71, 'Code scanning results', 'failure', {
        app: { name: 'CodeQL', slug: 'github-advanced-security' },
        ...extra,
      });
    const outside = (extra: object = {}) =>
      checkRun(72, 'deploy', 'failure', { app: { name: 'Vercel', slug: 'vercel' }, ...extra });

    it('does not take the first run as the result when a second workflow fails later', async () => {
      mockFetch([
        { workflow_runs: [run(10, 'CodeQL', 'success'), run(9, 'ci', 'failure')] },
        { jobs: [] },
        { jobs: [{ id: 4, name: 'lint', conclusion: 'failure' }] },
        { check_runs: [] },
        { statuses: [] },
      ]);
      const { snapshot } = await service().readBranchPipeline(ref);
      expect(snapshot?.status).toBe('failed');
      expect(snapshot?.runs.map((item) => item.id)).toEqual([10, 9]);
      expect(snapshot?.id).toBe(9);
      expect(snapshot?.jobs).toEqual([{ id: 4, name: 'ci / lint', stage: '', status: 'failed', allowFailure: false }]);
    });

    it('asks only for the runs of the commit it is given, so other runs cannot push them out of the page', async () => {
      const seen = mockFetch([{ workflow_runs: [] }, { check_runs: [] }, { statuses: [] }]);
      await service().readBranchPipeline(ref);
      expect(seen[0]?.url).toContain('&head_sha=abc&');
    });

    it('reads a failed code scanning check with every annotation and its summary', async () => {
      const seen = mockFetch([
        { workflow_runs: [run(9, 'ci', 'success')] },
        { jobs: [] },
        {
          check_runs: [
            checkRun(5, 'lint', 'success', { check_suite: { id: 90 }, app: { name: 'GitHub Actions' } }),
            scanning({ output: { summary: '2 new alerts' } }),
          ],
        },
        { statuses: [] },
        [
          { path: 'src/a.ts', start_line: 3, annotation_level: 'failure', title: 'Path injection', message: 'first' },
          { path: 'src/b.ts', start_line: 8, annotation_level: 'warning', title: 'Taint', message: 'second' },
        ],
      ]);
      const { snapshot } = await service().readBranchPipeline(ref);
      expect(snapshot?.status).toBe('success');
      expect(snapshot?.checks.map((check) => [check.name, check.workflow])).toEqual([
        ['ci / lint', true],
        ['Code scanning results', false],
      ]);
      const failed = snapshot?.checks[1];
      expect(failed?.summary).toBe('2 new alerts');
      expect(failed?.annotations.map((note) => `${note.path}:${note.line} ${note.message}`)).toEqual([
        'src/a.ts:3 first',
        'src/b.ts:8 second',
      ]);
      expect(seen[2]?.url).toContain('/commits/abc/check-runs?filter=latest&per_page=100');
      expect(seen[4]?.url).toContain('/check-runs/71/annotations');
    });

    it('returns red for a failed commit status of another app', async () => {
      mockFetch([
        { workflow_runs: [run(9, 'ci', 'success')] },
        { jobs: [] },
        { check_runs: [] },
        {
          statuses: [
            { id: 5, state: 'failure', context: 'deploy/preview', description: 'build broke', target_url: 'https://x' },
          ],
        },
      ]);
      const { snapshot } = await service().readBranchPipeline(ref);
      expect(snapshot?.status).toBe('failed');
      expect(snapshot?.checks).toMatchObject([{ name: 'deploy/preview', status: 'failed', summary: 'build broke' }]);
    });

    it('stays running while a commit status is pending', async () => {
      mockFetch([
        { workflow_runs: [run(9, 'ci', 'success')] },
        { jobs: [] },
        { check_runs: [] },
        { statuses: [{ id: 5, state: 'pending', context: 'deploy/preview' }] },
      ]);
      expect((await service().readBranchPipeline(ref)).snapshot?.status).toBe('running');
    });

    it('is green when every check is success, neutral or skipped', async () => {
      mockFetch([
        { workflow_runs: [run(9, 'ci', 'success'), run(8, 'docs', 'skipped')] },
        { jobs: [] },
        { jobs: [] },
        {
          check_runs: [checkRun(71, 'Code scanning results', 'neutral'), checkRun(72, 'extra', 'skipped')],
        },
        { statuses: [{ id: 5, state: 'success', context: 'deploy/preview' }] },
      ]);
      const { snapshot } = await service().readBranchPipeline(ref);
      expect(snapshot?.status).toBe('success');
    });

    it('follows every page of check runs', async () => {
      const page = Array.from({ length: 100 }, (_, index) => checkRun(100 + index, `c${index}`, 'success'));
      const seen = mockFetch([
        { workflow_runs: [run(9, 'ci', 'success')] },
        { jobs: [] },
        { check_runs: page },
        { check_runs: [checkRun(300, 'last', 'success')] },
        { statuses: [] },
      ]);
      const { snapshot } = await service().readBranchPipeline(ref);
      expect(snapshot?.checks).toHaveLength(101);
      expect(seen[3]?.url).toContain('page=2');
    });

    it('reports a commit that has an app check and no workflow run', async () => {
      mockFetch([{ workflow_runs: [] }, { check_runs: [outside()] }, { statuses: [] }, []]);
      const { snapshot } = await service().readBranchPipeline(ref);
      expect(snapshot?.runs).toEqual([]);
      expect(snapshot?.status).toBe('failed');
    });

    it('leaves the branch green for a failed check run of a workflow that is no run of the branch', async () => {
      mockFetch([
        { workflow_runs: [run(9, 'ci', 'success')] },
        { jobs: [] },
        {
          check_runs: [
            checkRun(80, 'release', 'failure', {
              check_suite: { id: 999 },
              app: { name: 'GitHub Actions', slug: 'github-actions' },
            }),
          ],
        },
        { statuses: [] },
        [],
      ]);
      const { snapshot } = await service().readBranchPipeline(ref);
      expect(snapshot?.status).toBe('success');
      expect(snapshot?.checks).toMatchObject([{ name: 'release', status: 'failed', counts: false }]);
    });

    it('leaves the branch green for a failed code scanning check, which stays listed', async () => {
      mockFetch([
        { workflow_runs: [run(9, 'ci', 'success')] },
        { jobs: [] },
        { check_runs: [scanning()] },
        { statuses: [] },
        [],
      ]);
      const { snapshot } = await service().readBranchPipeline(ref);
      expect(snapshot?.status).toBe('success');
      expect(snapshot?.checks).toMatchObject([{ name: 'Code scanning results', status: 'failed', counts: false }]);
    });

    it.each(['push', 'pull_request', 'pull_request_target'])(
      'is red for a failed %s run of the branch',
      async (event) => {
        mockFetch([{ workflow_runs: [run(9, 'ci', 'failure', { event })] }, { jobs: [] }, ...QUIET]);
        expect((await service().readBranchPipeline(ref)).snapshot?.status).toBe('failed');
      },
    );

    it('is red for a failed push run when a newer pull request run of the same workflow passes on the commit', async () => {
      mockFetch([
        {
          workflow_runs: [
            run(42, 'ci', 'success', { workflow_id: 7, run_number: 42, event: 'pull_request' }),
            run(41, 'ci', 'failure', { workflow_id: 7, run_number: 41, event: 'push' }),
          ],
        },
        { jobs: [] },
        { jobs: [] },
        ...QUIET,
      ]);
      const { snapshot } = await service().readBranchPipeline(ref);
      expect(snapshot?.status).toBe('failed');
      expect(snapshot?.runs.map((item) => item.id)).toEqual([42, 41]);
    });

    it('is red for a failed check run of an outside app', async () => {
      mockFetch([
        { workflow_runs: [run(9, 'ci', 'success')] },
        { jobs: [] },
        { check_runs: [outside()] },
        { statuses: [] },
        [],
      ]);
      const { snapshot } = await service().readBranchPipeline(ref);
      expect(snapshot?.status).toBe('failed');
      expect(snapshot?.checks).toMatchObject([{ name: 'deploy', counts: true }]);
    });

    it('is running for a running check run of an outside app', async () => {
      mockFetch([
        { workflow_runs: [run(9, 'ci', 'success')] },
        { jobs: [] },
        { check_runs: [outside({ status: 'in_progress', conclusion: null })] },
        { statuses: [] },
      ]);
      expect((await service().readBranchPipeline(ref)).snapshot?.status).toBe('running');
    });

    it('is red for a failed commit status', async () => {
      mockFetch([
        { workflow_runs: [run(9, 'ci', 'success')] },
        { jobs: [] },
        { check_runs: [] },
        { statuses: [{ id: 5, state: 'error', context: 'ci/other' }] },
      ]);
      const { snapshot } = await service().readBranchPipeline(ref);
      expect(snapshot?.status).toBe('failed');
      expect(snapshot?.checks).toMatchObject([{ name: 'ci/other', counts: true }]);
    });

    it('leaves the branch green for failed runs of a schedule and a dynamic event, with their check runs', async () => {
      mockFetch([
        {
          workflow_runs: [
            run(9, 'ci', 'success'),
            run(10, 'nightly', 'failure', { event: 'schedule' }),
            run(11, 'CodeQL', 'failure', { event: 'dynamic' }),
          ],
        },
        { jobs: [] },
        {
          check_runs: [
            checkRun(81, 'nightly', 'failure', { check_suite: { id: 100 }, app: { slug: 'github-actions' } }),
            checkRun(82, 'Analyze', 'failure', { check_suite: { id: 110 }, app: { slug: 'github-actions' } }),
          ],
        },
        { statuses: [] },
        [],
        [],
      ]);
      const { snapshot } = await service().readBranchPipeline(ref);
      expect(snapshot?.status).toBe('success');
      expect(snapshot?.runs.map((item) => item.id)).toEqual([9]);
      expect(snapshot?.checks.map((check) => [check.name, check.counts])).toEqual([
        ['nightly', false],
        ['Analyze', false],
      ]);
    });
  });

  it('names a rejected token', async () => {
    mockFetch([null], 401);
    await expect(service().findMergeRequest({ project: 'acme/demo', source: 'feature/PROJ-1-ship' })).rejects.toThrow(
      'GITHUB_TOKEN was rejected',
    );
  });

  it('reads a job log after the blob host answers 403 twice', async () => {
    const seen = mockLogs([403, 403, 200]);
    const result = await service().readJobTrace('acme/demo', 4);
    expect(result.trace).toBe('the log');
    expect(seen).toHaveLength(3);
  });

  it('says the log is unavailable when the blob host answers 403 three times', async () => {
    const seen = mockLogs([403, 403, 403]);
    const failure = service().readJobTrace('acme/demo', 4);
    await expect(failure).rejects.toThrow(
      'job log unavailable: HTTP 403 from productionresultssa16.blob.core.windows.net',
    );
    await expect(failure).rejects.not.toThrow('was rejected');
    expect(seen).toHaveLength(3);
  });

  it('still names a rejected token for a 403 from the api host, after one attempt', async () => {
    const seen = mockFetch([null], 403);
    await expect(service().readJobTrace('acme/demo', 4)).rejects.toThrow('GITHUB_TOKEN was rejected');
    expect(seen).toHaveLength(1);
  });

  it('never gives the token text for a response from another host', async () => {
    for (const status of [401, 403]) {
      mockLogs([status, status, status]);
      const failure = service().readJobTrace('acme/demo', 4);
      await expect(failure).rejects.toThrow(
        `job log unavailable: HTTP ${status} from productionresultssa16.blob.core.windows.net`,
      );
      await expect(failure).rejects.not.toThrow('was rejected');
    }
    mockFetch([null], 403);
    await expect(service().readJobTrace('acme/demo', 4)).rejects.toThrow('GITHUB_TOKEN was rejected');
  });

  it('builds a github https push url from ssh origin', () => {
    const host = service({ GITHUB_BASE_URL: 'https://github.com', GITHUB_TOKEN: 'tok' });
    expect(host.pushUrl('git@github.com:acme/demo.git')).toBe('https://x-access-token:tok@github.com/acme/demo.git');
    expect(host.pushUrl('git@gitlab.example:group/demo.git')).toBeNull();
  });

  it('names a missing token', async () => {
    await expect(
      service({ GITHUB_TOKEN: '' }).findMergeRequest({ project: 'acme/demo', source: 'feature/PROJ-1-ship' }),
    ).rejects.toThrow('GITHUB_TOKEN is missing');
  });

  it('reads the current user with one GET', async () => {
    const seen = mockFetch([{ id: 1 }]);
    await service().readCurrentUser();
    expect(seen).toHaveLength(1);
    expect(seen[0]?.method).toBe('GET');
    expect(seen[0]?.url).toBe('https://api.github.com/user');
    expect(seen[0]?.headers.Authorization).toBe(`Bearer ${TOKEN}`);
  });

  it('names a rejected token when the current user is refused', async () => {
    mockFetch([{}], 401);
    await expect(service().readCurrentUser()).rejects.toThrow('was rejected');
  });
});

describe('github host ciEnabled', () => {
  const original = global.fetch;
  const WORKFLOWS = 'https://api.github.com/repos/acme/demo/actions/workflows?per_page=1';
  const HEAD = [{ default_branch: 'main' }, { commit: { sha: 'abc' } }];

  beforeEach(() => {
    instantBackoff();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    global.fetch = original;
  });

  it('is true for a repository with an Actions workflow, and reads nothing else', async () => {
    const seen = mockFetch([{ total_count: 1, workflows: [{ id: 1 }] }]);
    await expect(service().ciEnabled('acme/demo')).resolves.toBe(true);
    expect(seen.map((call) => call.url)).toEqual([WORKFLOWS]);
  });

  it('is true for a repository with no workflow whose default branch head has a commit status of another CI', async () => {
    const seen = mockFetch([
      { total_count: 0, workflows: [] },
      ...HEAD,
      { check_runs: [] },
      { statuses: [{ id: 3, context: 'ci/jenkins', state: 'success' }] },
    ]);
    await expect(service().ciEnabled('acme/demo')).resolves.toBe(true);
    expect(seen[3]?.url).toContain('/commits/abc/check-runs');
  });

  it('is false for a repository with no workflow, no check and no status', async () => {
    mockFetch([{ total_count: 0, workflows: [] }, ...HEAD, ...QUIET]);
    await expect(service().ciEnabled('acme/demo')).resolves.toBe(false);
  });

  it('waits for the access on a 404 of the workflows, naming the repository and the access', async () => {
    mockFetch([{ message: 'Not Found' }], 404);
    const refused = await service()
      .ciEnabled('acme/demo')
      .catch((error: unknown) => error);
    expect(isHostOutage(refused)).toBe(true);
    expect((refused as HostUnavailable).detail).toContain('acme/demo');
    expect((refused as HostUnavailable).detail).toContain('Actions');
  });
});

const BLOB = 'https://productionresultssa16.blob.core.windows.net/logs/4';

/** The logs endpoint redirects to a blob host; each call answers the next status. */
function mockLogs(statuses: number[]): string[] {
  const seen: string[] = [];
  global.fetch = jest.fn((url: string) => {
    seen.push(String(url));
    const code = statuses[seen.length - 1] ?? 200;
    return Promise.resolve({
      status: code,
      ok: code === 200,
      url: BLOB,
      headers: { get: () => 'text/plain' },
      arrayBuffer: () => Promise.resolve(Buffer.from('the log')),
    });
  }) as unknown as typeof fetch;
  return seen;
}
