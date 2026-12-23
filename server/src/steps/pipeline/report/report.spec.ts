import {
  cancelErrorNote,
  ciResult,
  checkFacts,
  checkTrace,
  ciTitle,
  classify,
  parsePipelineRefs,
  parseStartedAttempts,
  renderNone,
  renderStartedAttempts,
  unchangedSincePipeline,
  renderPass,
  verdictOf,
  waitingFor,
  type Seen,
} from './report';
import { renderFail } from './failure-report';
import { mkdirSync, mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { basename, join } from 'path';
import { clearGitFaults, failGit } from '../../../testing/git-fault.spec-helpers';
import { git } from '../../../testing/git-fixture';

import type * as GitFault from '../../../testing/git-fault.spec-helpers';

jest.mock('child_process', () =>
  jest.requireActual<typeof GitFault>('../../../testing/git-fault.spec-helpers').faultyChildProcess(),
);

function item(overrides: Partial<Seen> = {}): Seen {
  const seen = {
    project: 'app',
    id: 5,
    sha: 'abc123',
    url: 'https://ci.example/5',
    status: 'success',
    jobs: [],
    checks: [],
    ...overrides,
  };
  return { runs: [{ id: 5, status: seen.status, url: seen.url, jobs: seen.jobs }], ...seen };
}

describe('pipeline report', () => {
  it('renders a pass with each project, its pipeline, sha and warnings', () => {
    expect(renderPass([item()], ['app lint'])).toBe(
      'result: pass\nproject: app\npipeline: 5\nsha: abc123\nwarning: app lint\n',
    );
  });

  it('renders none with the projects that did not start', () => {
    expect(renderNone([item()])).toBe('result: none\nnothing started\nproject: app\n');
  });

  it('lists the failed and canceled pipelines when no job trace was read', () => {
    const text = renderFail([], [item({ status: 'failed' }), item({ project: 'lib' })], 'stopped');
    expect(text).toBe('stopped\nresult: fail\nproject: app\npipeline: 5\nstatus: failed\nurl: https://ci.example/5\n');
  });

  it('renders each failed job with its readable trace', () => {
    const failure = { project: 'app', pipelineId: 5, name: 'lint', stage: 'test', url: '', trace: 'boom' };
    expect(renderFail([failure], [item({ status: 'failed' })])).toBe(
      'result: fail\nproject: app\npipeline: 5\njob: lint\nstage: test\n\nboom\n',
    );
  });

  it('renders a cancel note with a placeholder job when none is named', () => {
    expect(
      cancelErrorNote(
        [{ project: 'app', id: 5, status: 'running', url: 'https://ci.example/5', jobs: [] }],
        ['app: pipeline id is missing'],
      ),
    ).toBe(
      'result: fail\nproject: app\npipeline: 5\nurl: https://ci.example/5\njob: running\ncancel: app: pipeline id is missing',
    );
  });

  it('reads project, ref and sha from each pipeline ref block', () => {
    expect(parsePipelineRefs('project: app\nref: main\nsha: abc123\nproject: lib\nref: dev\n')).toEqual([
      { project: 'app', ref: 'main', sha: 'abc123' },
      { project: 'lib', ref: 'dev', sha: '' },
    ]);
  });

  it('names the attempts a re-run started in the pipeline ref body, and leaves the refs as they were', () => {
    const body = `project: app\nref: main\nsha: abc123\n${renderStartedAttempts([{ project: 'app', id: 9, attempt: 2 }])}`;
    expect(parseStartedAttempts(body)).toEqual([{ project: 'app', id: 9, attempt: 2 }]);
    expect(parsePipelineRefs(body)).toEqual([{ project: 'app', ref: 'main', sha: 'abc123' }]);
    expect(parseStartedAttempts('project: app\nref: main\nrerun: app x 2\n')).toEqual([]);
  });

  describe('classify', () => {
    const jobs = (...statuses: string[]) =>
      item({
        status: 'failed',
        jobs: statuses.map((status, index) => ({
          id: index,
          name: `j${index}`,
          stage: '',
          status,
          allowFailure: false,
        })),
      });

    it('takes an empty job list as a failure', () => {
      expect(classify([item({ status: 'failed' })])).toBe('failed');
    });

    it('lets a failed job win over jobs that never ran', () => {
      expect(classify([jobs('queued', 'failed')])).toBe('failed');
    });

    it('calls jobs that never ran not-run', () => {
      expect(classify([jobs('queued', 'pending')])).toBe('not-run');
      expect(classify([jobs('timed_out', 'startup_failure')])).toBe('not-run');
      expect(classify([jobs('canceled')])).toBe('not-run');
    });

    it('calls only timed-out jobs a timeout', () => {
      expect(classify([jobs('timed_out')])).toBe('timeout');
    });
  });

  it('labels a finished run with no failed job as not run', () => {
    const seen = [
      item({ status: 'failed', jobs: [{ id: 1, name: 'a', stage: '', status: 'queued', allowFailure: false }] }),
    ];
    expect(ciResult({ seen, verdict: 'red' })).toBe('did not run: app');
  });

  describe('checks without a workflow', () => {
    const check = {
      id: 31,
      name: 'Code scanning results',
      app: 'CodeQL',
      status: 'failed' as const,
      durationMs: 0,
      url: '',
      summary: '2 alerts',
      annotations: [
        { path: 'a.ts', line: 3, level: 'failure', title: 'Injection', message: 'first' },
        { path: 'b.ts', line: 9, level: 'warning', title: '', message: 'second' },
      ],
      workflow: false,
      counts: true,
    };

    it('reads a failed app check as a defect even when a job never started', () => {
      const queued = { id: 1, name: 'a', stage: '', status: 'queued', allowFailure: false };
      expect(classify([item({ status: 'failed', jobs: [queued], checks: [check] })])).toBe('failed');
    });

    it('writes the summary and one line per annotation', () => {
      expect(checkTrace(check)).toBe('2 alerts\na.ts:3 failure Injection: first\nb.ts:9 warning second');
    });

    it('renders an app check whole, with its name and app', () => {
      const lines = Array.from({ length: 300 }, (_, index) => `x.ts:${index} failure t: m`).join('\n');
      const failure = {
        project: 'app',
        pipelineId: 31,
        name: 'CodeQL / Code scanning results',
        stage: '',
        url: '',
        trace: lines,
        check: true as const,
      };
      expect(renderFail([failure], [item({ status: 'failed' })])).toContain(`\n\n${lines}\n`);
    });

    it('ignores a running or failed check that does not count', () => {
      const running = { ...check, status: 'running' as const, counts: false };
      const failed = { ...check, counts: false };
      expect(verdictOf([item({ status: 'success', checks: [running, failed] })])).toBe('green');
      expect(waitingFor([item({ status: 'success', checks: [running] })])).toBeNull();
      expect(waitingFor([item({ status: 'success', checks: [{ ...running, counts: true }] })])).toBe(
        'waiting for check Code scanning results',
      );
    });

    it('keeps its checks out of the facts when none were listed', () => {
      expect(checkFacts([item()])).toEqual({});
      expect(checkFacts([item({ checks: [check] })]).checks?.[0]).toMatchObject({ name: 'Code scanning results' });
      expect(checkFacts([item({ checks: [{ ...check, counts: false }] })]).checks?.[0]).toMatchObject({
        counts: false,
      });
      expect(checkFacts([item({ checks: [{ ...check, counts: true }] })]).checks?.[0]).toMatchObject({ counts: true });
    });
  });
});

describe('unchangedSincePipeline', () => {
  function repoWithRecord(): { path: string; record: string; mounts: { hostPath: string; containerPath: string }[] } {
    const path = mkdtempSync(join(tmpdir(), 'swarmloop-unchanged-'));
    git(path, ['init', '-q']);
    git(path, ['remote', 'add', 'origin', 'https://gitlab.example/group/demo.git']);
    git(path, ['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'one']);
    const sha = git(path, ['rev-parse', 'HEAD']);
    return {
      path,
      record: `project: group/demo\nref: feature/x\nsha: ${sha}\n`,
      mounts: [{ hostPath: path, containerPath: '/work' }],
    };
  }

  afterEach(() => {
    clearGitFaults();
  });

  /** The stored origins of the checkouts, by name. */
  function stored(origins: Record<string, string | null>) {
    return { originOf: async (repo: string) => origins[repo] ?? null };
  }

  it('says unchanged when the tree is the one CI ran on', async () => {
    const { path, record, mounts } = repoWithRecord();

    expect(
      await unchangedSincePipeline(
        record,
        mounts,
        stored({ [basename(path)]: 'https://gitlab.example/group/demo.git' }),
      ),
    ).toBe(true);
  });

  it('reads the project from the stored origin, never from git', async () => {
    const { path, record, mounts } = repoWithRecord();
    failGit(['remote', 'get-url'], { stderr: 'fatal: detected dubious ownership in repository' });
    git(path, ['remote', 'set-url', 'origin', 'https://gitlab.example/other/elsewhere.git']);

    expect(
      await unchangedSincePipeline(
        record,
        mounts,
        stored({ [basename(path)]: 'https://gitlab.example/group/demo.git' }),
      ),
    ).toBe(true);
  });

  it('compares nothing for a tree with no stored origin', async () => {
    const { record, mounts } = repoWithRecord();

    expect(await unchangedSincePipeline(record, mounts, stored({}))).toBeNull();
  });

  it('fails with the name and the path for a worktree with a record but no git tree', async () => {
    const { path, record } = repoWithRecord();
    const nested = join(path, 'sub');
    mkdirSync(nested);

    await expect(
      unchangedSincePipeline(
        record,
        [{ hostPath: nested, containerPath: '/work' }],
        stored({ sub: 'https://gitlab.example/group/demo.git' }),
      ),
    ).rejects.toThrow(`${basename(nested)}: no git tree at ${nested}`);
  });
});

describe('ciTitle', () => {
  it('names each watched project with its own commit', () => {
    expect(
      ciTitle([
        { project: 'group/app', ref: 'feature/x', sha: '82342ab1111' },
        { project: 'group/lib', ref: 'feature/x', sha: '1d2e3f49999' },
      ]),
    ).toBe('Wait for CI on group/app 82342ab, group/lib 1d2e3f4');
  });

  it('names the ref of a project whose commit is not known', () => {
    expect(ciTitle([{ project: 'group/app', ref: 'feature/x' }])).toBe('Wait for CI on group/app feature/x');
  });
});
