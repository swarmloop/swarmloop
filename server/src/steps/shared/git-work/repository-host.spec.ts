import { Logger } from '@nestjs/common';
import { HostUnavailable } from '../../../core/errors/swarmloop-error';
import type { PipelineCheck, PipelineSnapshot } from '../../../integrations/code-host/code-host';
import type { CodeHostRegistry } from '../../../integrations/code-host/code-host.registry';
import { FakeBacklogHost, pipelineOf } from '../../../testing/fakes/fake-backlog-host';
import { FakeClock } from '../../../core/fake-clock.spec-helpers';
import { MainReruns } from '../ci-outage/main-reruns';
import { RepositoryHost } from './repository-host';
import type { RepositoryOrigins } from './repository-origins';
import type { RunNames } from '../reports/run-names';

function check(name: string, status: PipelineCheck['status'], durationMs = 1000): PipelineCheck {
  return {
    id: 1,
    name,
    app: '',
    status,
    durationMs,
    url: '',
    summary: '',
    annotations: [],
    workflow: true,
    counts: true,
  };
}

/** A failed pipeline of one run whose jobs failed before the project's steps (`before`) or in one of them. */
function failedRun(before: boolean, ...jobIds: number[]): PipelineSnapshot {
  const jobs = jobIds.map((id) => ({
    id,
    name: `job ${id}`,
    stage: '',
    status: 'failed',
    allowFailure: false,
    failedBeforeSteps: before,
  }));
  const checks = jobs.map((job) => check(job.name, 'failed'));
  return { ...pipelineOf('failed', checks), jobs, runs: [{ id: 9, status: 'failed', url: '', jobs }] };
}

const run = {
  id: 1,
  codeHost: 'backlog-fake',
  startedBy: 'ada',
  key: 'PROJ-1',
  parentRunId: null,
  taskId: null,
  title: null,
};
const request = { project: 'acme/web', iid: 7 };

function setup(title: string | null = null) {
  const fake = new FakeBacklogHost();
  const clock = new FakeClock();
  fake.addProject('acme/web', 'main', 'web-head');
  const origins = new Map([['web', { origin: FakeBacklogHost.originOf('acme/web'), project: 'acme/web' }]]);
  const registry = {
    forRun: async () => registry,
    forOrigin: (origin: string) => (fake.matchesOrigin(origin) ? fake.name : null),
    byName: () => fake,
    hostFor: async () => fake,
  } as unknown as CodeHostRegistry;
  const names = { taskTitle: async () => title } as unknown as RunNames;
  const originsOf = { of: async (repo: string) => origins.get(repo) } as unknown as RepositoryOrigins;
  return { fake, clock, host: new RepositoryHost(originsOf, registry, names, new MainReruns(clock)) };
}

describe('RepositoryHost', () => {
  afterEach(() => jest.restoreAllMocks());

  it('reads a green main', async () => {
    const { fake, host } = setup();
    fake.setPipeline('acme/web', pipelineOf('success', [check('test', 'success', 4000)], 'https://ci/1'));

    await expect(host.main('web', 'ada')).resolves.toEqual({
      repository: 'web',
      branch: 'main',
      state: 'green',
      head: 'web-head',
      failingJobs: [],
      durationMs: 4000,
      url: 'https://ci/1',
    });
  });

  it('reads a main with a running pipeline as pending', async () => {
    const { fake, host } = setup();
    fake.setPipeline('acme/web', pipelineOf('running', [check('test', 'running')]));

    expect((await host.main('web', 'ada')).state).toBe('pending');
  });

  it('reads a main whose branch has no pipeline at all as none', async () => {
    const { host } = setup();

    await expect(host.main('web', 'ada')).resolves.toMatchObject({ state: 'none', durationMs: null, url: null });
  });

  it('reads a snapshot with no runs and no checks as none', async () => {
    const { fake, host } = setup();
    fake.setPipeline('acme/web', pipelineOf('success'));

    expect((await host.main('web', 'ada')).state).toBe('none');
  });

  it('reads a head with no pipeline on a branch that has an earlier pipeline as pending', async () => {
    const { fake, host } = setup();
    fake.setPipeline('acme/web', pipelineOf('success', [check('test', 'success')]));
    fake.setHead('acme/web', 'web-head-2');

    expect((await host.main('web', 'ada')).state).toBe('pending');
  });

  it('reads a main of a project the host reports no CI for as none, without reading its pipelines', async () => {
    const { fake, host } = setup();
    fake.setCiEnabled('acme/web', false);

    await expect(host.main('web', 'ada')).resolves.toMatchObject({ state: 'none', head: 'web-head' });
    expect(fake.calls.map((call) => call.name)).not.toContain('readBranchPipeline');
  });

  it('gives a gate no failing and no pending checks when the host reports no CI', async () => {
    const { fake, host } = setup();
    fake.setGate('acme/web', 7, { mergeability: 'clean' });
    fake.setChecks('acme/web', 7, [check('lint', 'failed'), check('test', 'running')]);
    fake.setCiEnabled('acme/web', false);

    await expect(host.gate(run, request, 'feature')).resolves.toMatchObject({ failing: [], pending: [] });
  });

  it('rejects with the wait for the access when the host does not show the CI of the repository', async () => {
    const { fake, host } = setup();
    fake.refuseCi('acme/web', '2030-01-01T00:00:00.000Z');

    const refused = await host.main('web', 'ada').catch((error: unknown) => error);

    expect(refused).toBeInstanceOf(HostUnavailable);
    expect((refused as HostUnavailable).detail).toContain('acme/web');
    expect((refused as HostUnavailable).detail).toContain('CI read access');
    expect((refused as HostUnavailable).retryAt).toBe('2030-01-01T00:00:00.000Z');
  });

  it('logs the reading of a main once, until its state changes', async () => {
    const { fake, host } = setup();
    const lines: string[] = [];
    jest.spyOn(Logger.prototype, 'log').mockImplementation((message: unknown) => void lines.push(String(message)));
    fake.setCiEnabled('acme/web', false);

    await host.main('web', 'ada');
    await host.main('web', 'ada');
    expect(lines).toEqual(['main of web reads none']);

    fake.setCiEnabled('acme/web', true);
    fake.setHead('acme/web', 'web-head-2');
    fake.setPipeline('acme/web', pipelineOf('success', [check('test', 'success')]));
    await host.main('web', 'ada');
    expect(lines).toHaveLength(2);
    expect(lines[1]).toBe('main of web reads green');
  });

  it('reads a red main with its failing jobs and the duration', async () => {
    const { fake, host } = setup();
    fake.setPipeline(
      'acme/web',
      pipelineOf('failed', [check('lint', 'failed', 2000), check('test', 'canceled', 9000), check('build', 'success')]),
    );

    await expect(host.main('web', 'ada')).resolves.toMatchObject({
      state: 'red',
      failingJobs: ['lint', 'test'],
      durationMs: 9000,
    });
  });

  it('reads the whole log of a job of the repository', async () => {
    const { fake, host } = setup();
    const trace = Array.from({ length: 3000 }, (_, index) => `line ${index}`).join('\n');
    fake.setTrace(trace);

    await expect(host.readJobLog('web', 'ada', 'acme/web', 42)).resolves.toBe(trace);
  });

  it('names the failing and pending checks of a gate', async () => {
    const { fake, host } = setup();
    fake.setGate('acme/web', 7, { mergeability: 'blocked', blockedBy: 'checks' });
    fake.setChecks('acme/web', 7, [
      check('lint', 'failed'),
      check('test', 'running'),
      check('deploy', 'manual'),
      check('build', 'success'),
    ]);

    await expect(host.gate(run, request, 'feature')).resolves.toMatchObject({
      mergeability: 'blocked',
      head: 'acme/web-pr-7',
      failing: ['lint'],
      pending: ['test', 'deploy'],
    });
  });

  it('names no check that does not count in a gate', async () => {
    const { fake, host } = setup();
    fake.setGate('acme/web', 7, { mergeability: 'blocked', blockedBy: 'checks' });
    fake.setChecks('acme/web', 7, [
      { ...check('scan', 'failed'), counts: false },
      { ...check('preview', 'running'), counts: false },
      check('lint', 'failed'),
    ]);

    await expect(host.gate(run, request, 'feature')).resolves.toMatchObject({ failing: ['lint'], pending: [] });
  });

  it('reads the head the host reports for a merged request', async () => {
    const { fake, host } = setup();
    fake.setGate('acme/web', 7, { state: 'merged', sha: 'acme/web-merge-1', head: 'landed-head' });

    await expect(host.requestHead(run, request)).resolves.toBe('landed-head');
  });

  it('merges with the head as a guard and moves main to a commit with no pipeline', async () => {
    const { fake, host } = setup();
    fake.setPipeline('acme/web', pipelineOf('success', [check('test', 'success')]));

    const sha = await host.merge(run, 'web', 'Add it', request, 'acme/web-pr-7');

    expect(sha).toBe('acme/web-merge-1');
    expect(fake.calls.find((call) => call.name === 'mergeMergeRequest')?.args).toEqual([
      'acme/web',
      7,
      'acme/web-pr-7',
      { method: 'squash' },
    ]);
    expect((await host.main('web', 'ada')).state).toBe('pending');
  });

  it('merges with the title of the format when the repository has one', async () => {
    const { fake, host } = setup('Ship: Add it');

    await host.merge(run, 'web', 'Add it', request, 'acme/web-pr-7');

    expect(fake.calls.find((call) => call.name === 'mergeMergeRequest')?.args[3]).toEqual({
      method: 'squash',
      title: 'Ship: Add it',
    });
  });

  it('deletes a branch on the host of the run', async () => {
    const deleted: string[][] = [];
    const registry = {
      hostFor: async () => ({
        deleteBranch: async (project: string, branch: string) => void deleted.push([project, branch]),
      }),
    } as unknown as CodeHostRegistry;
    const host = new RepositoryHost({} as RepositoryOrigins, registry, {} as RunNames, new MainReruns(new FakeClock()));

    await host.deleteBranch(run, 'acme/web', 'task-1');

    expect(deleted).toEqual([['acme/web', 'task-1']]);
  });

  it('passes an outage through', async () => {
    const { fake, host } = setup();
    fake.hostDown('2026-11-16T10:00:00.000Z');

    await expect(host.main('web', 'ada')).rejects.toBeInstanceOf(HostUnavailable);
    await expect(host.merge(run, 'web', 'Add it', request, 'x')).rejects.toBeInstanceOf(HostUnavailable);
  });

  describe('the kept reading', () => {
    const ciReads = (fake: FakeBacklogHost) => fake.calls.filter((call) => call.name === 'readBranchPipeline').length;
    const headReads = (fake: FakeBacklogHost) => fake.calls.filter((call) => call.name === 'readDefaultHead').length;

    it.each([
      ['green', pipelineOf('success', [check('test', 'success')])],
      ['none', null],
    ] as const)('returns a %s reading on the same head without reading the CI again', async (state, pipeline) => {
      const { fake, host } = setup();
      fake.setPipeline('acme/web', pipeline);
      expect((await host.main('web', 'ada')).state).toBe(state);
      const reads = ciReads(fake);
      fake.setPipeline('acme/web', pipelineOf(state === 'green' ? 'failed' : 'success', [check('x', 'running')]));

      expect((await host.main('web', 'ada')).state).toBe(state);
      expect(ciReads(fake)).toBe(reads);
      expect(headReads(fake)).toBe(2);
    });

    it('reads the CI again while the kept reading is pending', async () => {
      const { fake, host } = setup();
      fake.setPipeline('acme/web', pipelineOf('running', [check('test', 'running')]));
      expect((await host.main('web', 'ada')).state).toBe('pending');

      fake.setPipeline('acme/web', pipelineOf('success', [check('test', 'success')]));

      expect((await host.main('web', 'ada')).state).toBe('green');
    });

    it('reads the CI again while the kept reading is red', async () => {
      const { fake, host } = setup();
      fake.setPipeline('acme/web', pipelineOf('failed', [check('test', 'failed')]));
      expect((await host.main('web', 'ada')).state).toBe('red');

      fake.setPipeline('acme/web', pipelineOf('success', [check('test', 'success')]));

      await expect(host.main('web', 'ada')).resolves.toMatchObject({ state: 'green', head: 'web-head' });
    });

    it('reads the CI again when the head moved', async () => {
      const { fake, host } = setup();
      fake.setPipeline('acme/web', pipelineOf('success', [check('test', 'success')]));
      await host.main('web', 'ada');

      fake.setHead('acme/web', 'web-head-2');
      fake.setPipeline('acme/web', pipelineOf('failed', [check('test', 'failed')]));

      await expect(host.main('web', 'ada')).resolves.toMatchObject({ state: 'red', head: 'web-head-2' });
    });

    it('gives the current branch with a kept reading', async () => {
      const { fake, host } = setup();
      await host.main('web', 'ada');
      jest.spyOn(fake, 'readDefaultHead').mockResolvedValue({ branch: 'trunk', sha: 'web-head' });

      await expect(host.main('web', 'ada')).resolves.toMatchObject({ branch: 'trunk', head: 'web-head' });
    });

    it('keeps nothing from an outage', async () => {
      const { fake, host } = setup();
      fake.refuseCi('acme/web', '2030-01-01T00:00:00.000Z');
      await expect(host.main('web', 'ada')).rejects.toBeInstanceOf(HostUnavailable);

      fake.refuseCi('acme/web', null);
      fake.setPipeline('acme/web', pipelineOf('success', [check('test', 'success')]));

      expect((await host.main('web', 'ada')).state).toBe('green');
    });
  });

  describe('a main whose CI did not run the project steps', () => {
    it('reads as pending with the time of its next try, and is read again, not kept', async () => {
      const { fake, host, clock } = setup();
      fake.setPipeline('acme/web', failedRun(true, 4));

      const first = await host.main('web', 'ada');
      expect(first.state).toBe('pending');
      expect(first.note).toContain('re-run 1 of 2 at 2026-01-01T00:01:00.000Z');
      expect(fake.reruns).toEqual([]);

      clock.advance(60_000);
      await expect(host.main('web', 'ada')).resolves.toMatchObject({ state: 'pending' });
      expect(fake.reruns).toEqual([{ project: 'acme/web', id: 9 }]);

      fake.setPipeline('acme/web', pipelineOf('success', [check('test', 'success')]));
      await expect(host.main('web', 'ada')).resolves.toMatchObject({ state: 'green' });
    });

    it('reads red with what was tried when the last re-run fails the same way', async () => {
      const { fake, host, clock } = setup();
      fake.setPipeline('acme/web', failedRun(true, 4));
      await host.main('web', 'ada');
      clock.advance(60_000);
      await host.main('web', 'ada');
      fake.setPipeline('acme/web', failedRun(true, 5));
      await host.main('web', 'ada');
      clock.advance(300_000);
      await host.main('web', 'ada');
      fake.setPipeline('acme/web', failedRun(true, 6));

      const last = await host.main('web', 'ada');
      expect(last.state).toBe('red');
      expect(last.note).toContain('2 of 2 re-runs were tried');
      expect(fake.reruns).toHaveLength(2);

      fake.setPipeline('acme/web', pipelineOf('success', [check('test', 'success')]));
      await expect(host.main('web', 'ada')).resolves.toMatchObject({ state: 'green' });
    });

    it('reads a failure in a step of the project as red, with no re-run and no note', async () => {
      const { fake, host, clock } = setup();
      fake.setPipeline('acme/web', failedRun(false, 4));
      clock.advance(600_000);

      const view = await host.main('web', 'ada');
      expect(view.state).toBe('red');
      expect(view.note).toBeUndefined();
      expect(fake.reruns).toEqual([]);
    });
  });
});
