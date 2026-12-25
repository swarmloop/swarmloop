import { instantBackoff } from '../../instant-backoff.spec-helpers';
import { mockFetch, service } from './code-host.spec-helpers';

/** The check runs and commit statuses of a commit that has none. */
const QUIET = [{ check_runs: [] }, { statuses: [] }];

describe('github host', () => {
  describe('every check of the commit', () => {
    const original = global.fetch;

    beforeEach(() => {
      instantBackoff();
    });

    afterEach(() => {
      jest.restoreAllMocks();
      global.fetch = original;
    });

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

    it('gives a job the name its run lists it under: the job alone for one workflow run, no other name for several', async () => {
      const check = (id: number, suite: number) =>
        checkRun(id, 'unit', 'success', { check_suite: { id: suite }, app: { name: 'GitHub Actions' } });
      mockFetch([
        { workflow_runs: [run(9, 'ci', 'success')] },
        { jobs: [{ id: 4, name: 'unit', conclusion: 'success' }] },
        { check_runs: [check(4, 90)] },
        { statuses: [] },
      ]);
      const single = await service().readBranchPipeline(ref);
      expect(single.snapshot?.checks[0]).toMatchObject({ name: 'ci / unit', jobName: 'unit' });

      mockFetch([
        { workflow_runs: [run(10, 'CodeQL', 'success'), run(9, 'ci', 'success')] },
        { jobs: [] },
        { jobs: [{ id: 4, name: 'unit', conclusion: 'success' }] },
        { check_runs: [check(4, 90)] },
        { statuses: [] },
      ]);
      const several = await service().readBranchPipeline(ref);
      expect(several.snapshot?.checks[0]).toMatchObject({ name: 'ci / unit' });
      expect(several.snapshot?.checks[0]).not.toHaveProperty('jobName');
    });

    it('puts the timing of every job, a successful one too, on the check of the same id', async () => {
      const step = (number: number, name: string, start: string, end: string, conclusion = 'success') => ({
        number,
        name,
        conclusion,
        started_at: `2026-12-20T10:${start}Z`,
        completed_at: `2026-12-20T10:${end}Z`,
      });
      const times = { created_at: '2026-12-20T10:00:00Z', started_at: '2026-12-20T10:00:05Z' };
      const own = { ...times, completed_at: '2026-12-20T10:03:05Z' };
      mockFetch([
        { workflow_runs: [run(9, 'ci', 'failure')] },
        {
          jobs: [
            {
              id: 4,
              name: 'unit',
              conclusion: 'success',
              ...own,
              steps: [
                step(1, 'Set up job', '00:05', '00:06'),
                step(2, 'Run actions/checkout@v4', '00:06', '00:09'),
                step(3, 'Run actions/setup-node@v4', '00:09', '00:19'),
                step(4, 'Run npm test', '00:19', '03:00'),
                step(5, 'Post Run actions/checkout@v4', '03:00', '03:02'),
                step(6, 'Complete job', '03:02', '03:05', 'failure'),
              ],
            },
            { id: 5, name: 'lint', conclusion: 'failure', ...times, completed_at: '2026-12-20T10:00:45Z' },
          ],
        },
        {
          check_runs: [
            checkRun(4, 'unit', 'success', { check_suite: { id: 90 }, app: { name: 'GitHub Actions' } }),
            checkRun(5, 'lint', 'failure', { check_suite: { id: 90 }, app: { name: 'GitHub Actions' } }),
          ],
        },
        { statuses: [{ id: 4, state: 'success', context: 'deploy/preview' }] },
      ]);
      const { snapshot } = await service().readBranchPipeline(ref);
      expect(snapshot?.jobs.map((job) => job.id)).toEqual([5]);
      expect(snapshot?.checks[0]).toMatchObject({
        name: 'ci / unit',
        jobName: 'unit',
        jobId: 4,
        queuedMs: 5000,
        startedAt: '2026-12-20T10:00:05Z',
        endedAt: '2026-12-20T10:03:05Z',
      });
      expect(snapshot?.checks[0]?.steps?.map((item) => item.setUp)).toEqual([true, true, true, false, true, true]);
      expect(snapshot?.checks[0]?.steps?.[3]).toEqual({
        name: 'Run npm test',
        ms: 161000,
        setUp: false,
        result: 'success',
      });
      expect(snapshot?.checks[0]?.steps?.[5]?.result).toBe('failure');
      expect(snapshot?.checks[1]).toMatchObject({ jobId: 5, queuedMs: 5000, endedAt: '2026-12-20T10:00:45Z' });
      expect(snapshot?.checks[1]).not.toHaveProperty('steps');
      expect(snapshot?.checks[2]).not.toHaveProperty('jobId');
      expect(snapshot?.checks[2]).not.toHaveProperty('jobName');
    });
  });
});
