import { basename } from 'path';
import type { RunEntity } from '../../history/entities';
import { makeRepo, writeFiles } from '../../git/repo.spec-helpers';
import { manifest, nothingWaits, setup } from './environments.spec-helpers';
import { RequiredCheckFailed } from './environments';

const SERVER = 'npm test --prefix server';
const AT = '2026-01-01T00:00:00.000Z';
interface StoredEnvironment {
  config: { checks: { name: string }[]; setup?: string; hosts?: unknown };
}

const entries = [
  { run: SERVER, name: 'server tests', paths: ['server/'] },
  { run: 'npm test --prefix dashboard', name: 'dashboard tests', paths: ['dashboard/'] },
  'npm run lint',
];

/** The time between two events of a spec, so that each event is strictly later than the one before it. */
const STEP_MS = 1000;

type Made = ReturnType<typeof setup>;

/** A visit of the checks, which moves the clock on after it, so a pass it records is later than the events before. */
async function visitRun(made: Made, run: Partial<RunEntity> = {}) {
  try {
    return await made.service.check({ ...made.input, run: run as RunEntity });
  } finally {
    made.clock.advance(STEP_MS);
  }
}

/** Stores one returned issue of the run, as a step does, then moves the clock on. */
function returnIssue(made: Made, issue: unknown): void {
  made.stored.push({ kind: 'issues', body: JSON.stringify([issue]), createdAt: made.clock.iso() });
  made.clock.advance(STEP_MS);
}

/** A failed pipeline's issue whose job trace names the command. */
const pipelineIssue = (command: string) => ({ source: 'pipeline', body: `$ ${command}\nfailed` });

describe('checks that passed on the same files', () => {
  /** A run that passed its commands once with `server/a.ts` changed, and a way to start the next visit. */
  async function afterFirstVisit(options: Parameters<typeof setup>[0] = {}) {
    const made = setup({ writes: true, config: { ...manifest, checks: entries }, ...options });
    const repo = made.input.mounts[0].hostPath;
    const key = basename(repo);
    writeFiles(repo, { 'server/a.ts': 'a\n' });
    await made.service.check(made.input);
    const visit = (run: Partial<RunEntity> = {}) => visitRun(made, run);
    const statuses = () => made.rows.slice(-3).map((row) => row.status);
    const stateOf = (kind: string) => made.stored.filter((item) => item.kind === `${kind}:${key}`);
    /** Stores a changed copy of the last document of a kind, as a later write of that kind would. */
    const rewrite = <Body>(kind: string, edit: (body: Body) => void) => {
      const body = JSON.parse(stateOf(kind).at(-1)?.body ?? '{}') as Body;
      edit(body);
      made.stored.push({ kind: `${kind}:${key}`, body: JSON.stringify(body), createdAt: made.clock.iso() });
    };
    const pipelineFailed = (command: string) => returnIssue(made, pipelineIssue(command));
    return { ...made, repo, key, visit, statuses, stateOf, rewrite, pipelineFailed };
  }

  it('skips it when a return changes only files outside its paths, and counts it as passed', async () => {
    const run = await afterFirstVisit();
    expect(run.statuses()).toEqual(['passed', 'skipped', 'passed']);
    writeFiles(run.repo, { 'dashboard/b.ts': 'b\n' });
    const done = await run.visit();
    expect(done).toEqual({ passed: 3, total: 3, flaky: [], trees: expect.any(Object) });
    expect(run.statuses()).toEqual(['skipped', 'passed', 'passed']);
    const reason = `passed on these files at ${AT}`;
    expect(run.stored.map((item) => item.body)).toContain(
      JSON.stringify({
        repo: run.key,
        command: SERVER,
        name: 'server tests',
        skipped: true,
        exitCode: 0,
        tail: reason,
      }),
    );
    expect(run.live.log).toHaveBeenCalledWith(expect.objectContaining({ body: `server tests: ${reason}\n` }));
    expect(JSON.parse(run.stateOf('checks_skipped').at(-1)?.body ?? '{}')).toEqual({
      names: ['server tests'],
      passed: { 'server tests': reason },
    });
  });

  it.each([
    ['edits a tracked file under its paths', { 'server/a.ts': 'changed\n' }],
    ['adds an untracked file under its paths', { 'server/c.ts': 'c\n' }],
  ])('runs it when a return %s', async (_label, files) => {
    const run = await afterFirstVisit();
    writeFiles(run.repo, { ...files, 'dashboard/b.ts': 'b\n' });
    await run.visit();
    expect(run.statuses()).toEqual(['passed', 'passed', 'passed']);
  });

  it('runs a command without paths on every visit', async () => {
    const run = await afterFirstVisit();
    writeFiles(run.repo, { 'dashboard/b.ts': 'b\n' });
    const before = run.spawned.length;
    await run.visit();
    expect(run.rows.at(-1)).toMatchObject({ command: 'npm run lint', status: 'passed' });
    expect(run.spawned.slice(before).filter((launch) => launch.allowHosts.length === 0)).toHaveLength(2);
  });

  describe('a command without paths', () => {
    const bare = ['npm test', 'npm run lint'];

    /** A first visit where `npm test` fails and `npm run lint` passes, on a tree no later visit changes. */
    async function afterFailedVisit() {
      let failing = true;
      const made = setup({
        writes: true,
        config: { ...manifest, checks: bare },
        checkExit: (command) => (failing && command === 'npm test' ? 1 : 0),
      });
      const repo = made.input.mounts[0].hostPath;
      const key = basename(repo);
      await expect(made.service.check(made.input)).rejects.toThrow('required check failed');
      failing = false;
      const pipelineFailed = (command: string) => returnIssue(made, pipelineIssue(command));
      return { ...made, repo, key, visit: (run: Partial<RunEntity> = {}) => visitRun(made, run), pipelineFailed };
    }

    it('is skipped when it passed earlier in the run on the very tree this visit starts on', async () => {
      const run = await afterFailedVisit();
      const done = await run.visit();
      expect(done).toEqual({ passed: 2, total: 2, flaky: [], trees: expect.any(Object) });
      expect(run.rows.slice(-2).map((row) => [row.command, row.status])).toEqual([
        ['npm test', 'passed'],
        ['npm run lint', 'skipped'],
      ]);
      const reason = `passed on these files at ${AT}`;
      expect(run.stored.map((item) => item.body)).toContain(
        JSON.stringify({
          repo: run.key,
          command: 'npm run lint',
          name: 'npm run lint',
          skipped: true,
          exitCode: 0,
          tail: reason,
        }),
      );
      expect(run.live.log).toHaveBeenCalledWith(expect.objectContaining({ body: `npm run lint: ${reason}\n` }));
      const skipped = run.stored.filter((item) => item.kind === `checks_skipped:${run.key}`).at(-1);
      expect(JSON.parse(skipped?.body ?? '{}')).toEqual({
        names: ['npm run lint'],
        passed: { 'npm run lint': reason },
      });
    });

    it('runs again on the same tree when the run has a new generation', async () => {
      const run = await afterFailedVisit();
      await run.visit({ generation: 2 });
      expect(run.rows.slice(-2).map((row) => row.status)).toEqual(['passed', 'passed']);
    });

    it('runs again on the same tree when a failed pipeline named it after it passed', async () => {
      const run = await afterFailedVisit();
      run.pipelineFailed('npm run lint');
      await run.visit();
      expect(run.rows.slice(-2).map((row) => row.status)).toEqual(['passed', 'passed']);
    });

    it('runs again on the same tree when its kept tree cannot be read', async () => {
      const run = await afterFailedVisit();
      const body = JSON.parse(
        run.stored.filter((item) => item.kind === `command_passes:${run.key}`).at(-1)?.body ?? '{}',
      );
      body.commands['npm run lint'].tree = 'not-a-tree';
      run.stored.push({ kind: `command_passes:${run.key}`, body: JSON.stringify(body), createdAt: run.clock.iso() });
      await run.visit();
      expect(run.rows.slice(-2).map((row) => row.status)).toEqual(['passed', 'passed']);
    });
  });

  describe('runs it again when', () => {
    it('the run has a new generation', async () => {
      const run = await afterFirstVisit();
      writeFiles(run.repo, { 'dashboard/b.ts': 'b\n' });
      await run.visit({ generation: 2 });
      expect(run.statuses()).toEqual(['passed', 'passed', 'passed']);
    });

    it('a failed pipeline named it, though the change does not touch its paths', async () => {
      const run = await afterFirstVisit();
      writeFiles(run.repo, { 'dashboard/b.ts': 'b\n' });
      run.pipelineFailed(SERVER);
      await run.visit();
      expect(run.statuses()).toEqual(['passed', 'passed', 'passed']);
    });

    it('the image id is another one', async () => {
      let id = 'sha256:aaaa\n';
      const run = await afterFirstVisit({ imageId: () => id });
      id = 'sha256:bbbb\n';
      writeFiles(run.repo, { 'dashboard/b.ts': 'b\n' });
      await run.visit();
      expect(run.statuses()).toEqual(['passed', 'passed', 'passed']);
    });

    it.each([
      ['its entry changed', (body: StoredEnvironment) => (body.config.checks[0].name = 'server unit tests')],
      ['the setup changed', (body: StoredEnvironment) => (body.config.setup = 'npm ci --ignore-scripts')],
      ['the hosts changed', (body: StoredEnvironment) => (body.config.hosts = { agent: ['pub.dev'] })],
    ])('%s', async (_label, edit) => {
      const run = await afterFirstVisit();
      run.rewrite<StoredEnvironment>('environment', edit);
      writeFiles(run.repo, { 'dashboard/b.ts': 'b\n' });
      await run.visit();
      expect(run.statuses()).toEqual(['passed', 'passed', 'passed']);
    });

    it('it failed in the last visit, although its files are the ones it passed on', async () => {
      let failing = false;
      const run = await afterFirstVisit({ checkExit: (command) => (failing && command === SERVER ? 1 : 0) });
      failing = true;
      writeFiles(run.repo, { 'server/a.ts': 'broken\n' });
      await expect(run.visit()).rejects.toThrow('required check failed');
      failing = false;
      writeFiles(run.repo, { 'server/a.ts': 'a\n', 'dashboard/b.ts': 'b\n' });
      await run.visit();
      expect(run.statuses()).toEqual(['passed', 'passed', 'passed']);
    });

    it.each([
      ['its kept tree is missing from the repository', '0123456789abcdef0123456789abcdef01234567'],
      ['git cannot read its kept tree', 'not-a-tree'],
    ])('%s', async (_label, tree) => {
      const run = await afterFirstVisit();
      run.rewrite<{ commands: Record<string, { tree: string }> }>(
        'command_passes',
        (body) => (body.commands[SERVER].tree = tree),
      );
      writeFiles(run.repo, { 'dashboard/b.ts': 'b\n' });
      await run.visit();
      expect(run.statuses()).toEqual(['passed', 'passed', 'passed']);
    });
  });

  describe('a browser check while the run has state looks', () => {
    const e2e = { run: 'npm run e2e', name: 'e2e', paths: ['dashboard/'], browser: true };
    const screens = {
      serve: 'npm start',
      url: 'http://localhost:3000',
      pages: [{ name: 'overview', path: '/', sizes: [{ width: 20, height: 10 }] }],
    };

    /** A first visit that passed every command, then a visit that changes nothing: the checks passed on these very files. */
    async function afterPassingVisit() {
      const config = { ...manifest, screens, checks: [...entries, e2e] };
      const run = await afterFirstVisit({ config });
      return { ...run, lastRows: () => run.rows.slice(-4).map((row) => [row.command, row.status]) };
    }

    it('is skipped on a visit that changes nothing, as the whole repository passed', async () => {
      const run = await afterPassingVisit();
      await run.service.check(run.input);
      expect(run.lastRows()).toEqual([
        [SERVER, 'skipped'],
        ['npm test --prefix dashboard', 'skipped'],
        ['npm run lint', 'skipped'],
        ['npm run e2e', 'skipped'],
      ]);
    });

    it('runs on that visit, and the other commands are still skipped on their passes', async () => {
      const run = await afterPassingVisit();
      await run.service.check({ ...run.input, stateLooks: true });
      expect(run.lastRows()).toEqual([
        [SERVER, 'skipped'],
        ['npm test --prefix dashboard', 'skipped'],
        ['npm run lint', 'skipped'],
        ['npm run e2e', 'passed'],
      ]);
    });

    it('asks whether the run has state looks once, and runs the browser check on a yes', async () => {
      const run = await afterPassingVisit();
      const asked: Record<string, string>[] = [];
      await run.service.check({
        ...run.input,
        stateLooksAt: async (trees) => {
          asked.push(trees);
          return true;
        },
      });
      expect(asked).toHaveLength(1);
      expect(run.lastRows()).toEqual([
        [SERVER, 'skipped'],
        ['npm test --prefix dashboard', 'skipped'],
        ['npm run lint', 'skipped'],
        ['npm run e2e', 'passed'],
      ]);
    });
  });

  describe('a browser check whose screens are edited', () => {
    const server = { run: SERVER, name: 'server tests', paths: ['server/'] };
    const e2e = { run: 'npm run e2e', name: 'e2e', paths: ['dashboard/'], browser: true };
    const screens = {
      serve: 'npm start',
      url: 'http://localhost:3000',
      pages: [{ name: 'overview', path: '/', sizes: [{ width: 20, height: 10 }] }],
    };

    /** A first visit where both commands pass on a change under their own paths, then a way to read the last two rows. */
    async function afterBothPassed() {
      const made = setup({ writes: true, config: { ...manifest, screens, checks: [server, e2e] } });
      const repo = made.input.mounts[0].hostPath;
      writeFiles(repo, { 'server/a.ts': 'a\n', 'dashboard/b.ts': 'b\n' });
      await made.service.check(made.input);
      const lastRows = () => made.rows.slice(-2).map((row) => [row.command, row.status]);
      return { ...made, repo, lastRows };
    }

    it('stays skipped when a change outside its paths leaves the screens alone', async () => {
      const run = await afterBothPassed();
      writeFiles(run.repo, { 'README.md': 'r\n' });
      await visitRun(run);
      expect(run.lastRows()).toEqual([
        [SERVER, 'skipped'],
        ['npm run e2e', 'skipped'],
      ]);
    });

    it('runs again after an uncommitted edit of only its screens, and the other command stays skipped', async () => {
      const run = await afterBothPassed();
      const edited = { ...manifest, screens: { ...screens, url: 'http://localhost:4000' }, checks: [server, e2e] };
      writeFiles(run.repo, { '.swarmloop.json': `${JSON.stringify(edited)}\n` });
      await visitRun(run);
      expect(run.lastRows()).toEqual([
        [SERVER, 'skipped'],
        ['npm run e2e', 'passed'],
      ]);
    });
  });

  describe('a change under docs', () => {
    it.each([
      ['with docs', { docs: ['docs/'] }, ['skipped', 'skipped', 'passed']],
      ['without docs', {}, ['skipped', 'skipped', 'passed']],
    ])(
      'skips by paths and on the same files, and runs the command without paths: %s',
      async (_label, extra, expected) => {
        const run = await afterFirstVisit({ config: { ...manifest, checks: entries, ...extra } });
        writeFiles(run.repo, { 'docs/guide.md': 'guide\n' });
        await run.visit();
        expect(run.statuses()).toEqual(expected);
      },
    );
  });

  describe('a change outside every paths list', () => {
    it.each([
      ['a changed manifest', { '.swarmloop.json': `${JSON.stringify({ ...manifest, cache: [] })}\n` }],
      ['a changed Dockerfile', { '.swarmloop/Dockerfile': 'FROM node:22\n' }],
      ['a new root lockfile', { 'package-lock.json': '{}\n' }],
    ])('runs only the command without paths in a first visit: %s', async (_label, files) => {
      const made = setup({ writes: true, config: { ...manifest, checks: entries } });
      writeFiles(made.input.mounts[0].hostPath, files);
      await made.service.check(made.input);
      expect(made.rows.map((row) => row.status)).toEqual(['skipped', 'skipped', 'passed']);
    });

    it.each([
      ['a changed manifest', { '.swarmloop.json': `${JSON.stringify({ ...manifest, cache: [] })}\n` }],
      ['a changed Dockerfile', { '.swarmloop/Dockerfile': 'FROM node:22\n' }],
      ['a new root lockfile', { 'package-lock.json': '{}\n' }],
    ])('runs only the command without paths in a later visit: %s', async (_label, files) => {
      const run = await afterFirstVisit();
      writeFiles(run.repo, files);
      await run.visit();
      expect(run.statuses()).toEqual(['skipped', 'skipped', 'passed']);
    });
  });
});

describe('ProjectEnvironments architecture section', () => {
  const headFiles = (extra: object = {}) => ({
    '.swarmloop.json': JSON.stringify({ ...manifest, checks: ['npm test'], ...extra }),
  });

  it('returns a first set of checks with no architecture section, naming it', async () => {
    const made = setup({ writes: true, config: { ...manifest, checks: [] } });
    writeFiles(made.input.mounts[0].hostPath, headFiles());
    const error = await made.service.check(made.input).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(RequiredCheckFailed);
    expect((error as Error).message).toContain('no `architecture` section');
  });

  it('passes a repository that already had checks and has no section', async () => {
    const made = setup({ writes: true, config: { ...manifest, checks: ['npm test'] } });
    await expect(made.service.check(made.input)).resolves.toMatchObject({ total: 1 });
  });
});

describe('a return and the paths of a command', () => {
  /**
   * A run whose change touches only the dashboard, so the server command's paths are untouched. The server command fails
   * while the run is not stopped, so a visit after a failed pipeline or a checks return can fail or pass.
   */
  function untouchedServer() {
    let failing = true;
    const made = setup({
      writes: true,
      config: { ...manifest, checks: entries },
      checkExit: (command) => (failing && command === SERVER ? 1 : 0),
    });
    const repo = made.input.mounts[0].hostPath;
    const key = basename(repo);
    writeFiles(repo, { 'dashboard/b.ts': 'b\n' });
    return {
      ...made,
      key,
      stop: () => {
        failing = false;
      },
      visit: (run: Partial<RunEntity> = {}) => visitRun(made, run),
      pipelineFailed: (command: string) => returnIssue(made, pipelineIssue(command)),
      checksReturned: (command: string) =>
        returnIssue(made, { source: 'checks', body: 'failed', failed: [{ repo: key, command, tail: 'red' }] }),
      /** How many times the server command was started by a visit. */
      serverRuns: () => made.spawned.filter((launch) => launch.project?.shell === SERVER).length,
    };
  }

  it('skips a command with untouched paths that a checks return named: a return forces nothing', async () => {
    const run = untouchedServer();
    run.checksReturned(SERVER);
    await run.visit();
    expect(run.serverRuns()).toBe(0);
    expect(run.live.log).toHaveBeenCalledWith(
      expect.objectContaining({ body: 'server tests: no change under server/\n' }),
    );
  });

  it('runs a command a failed pipeline named on every visit until it passes, then skips it again', async () => {
    const run = untouchedServer();
    run.pipelineFailed(SERVER);
    await expect(run.visit()).rejects.toThrow(RequiredCheckFailed);
    await expect(run.visit()).rejects.toThrow(RequiredCheckFailed);
    expect(run.serverRuns()).toBe(2);
    run.stop();
    await run.visit();
    expect(run.serverRuns()).toBe(3);
    await run.visit();
    expect(run.serverRuns()).toBe(3);
  });

  it('keeps running a command a failed pipeline named across a checks return in between', async () => {
    const run = untouchedServer();
    run.pipelineFailed(SERVER);
    await expect(run.visit()).rejects.toThrow(RequiredCheckFailed);
    run.checksReturned(SERVER);
    run.stop();
    await run.visit();
    expect(run.serverRuns()).toBe(2);
  });

  it('runs a command a failed pipeline named when the files match an earlier whole pass', async () => {
    const run = untouchedServer();
    run.stop();
    await run.visit();
    expect(run.serverRuns()).toBe(0);
    run.pipelineFailed(SERVER);
    await run.visit();
    expect(run.serverRuns()).toBe(1);
  });

  it('rerun drops a failed command whose paths are untouched, and runs it when a failed pipeline named it', async () => {
    const run = untouchedServer();
    await run.service.prepare(run.input);
    const failed = [{ repo: run.key, command: SERVER, tail: '' }];
    expect(await run.service.rerun(run.input, failed, nothingWaits)).toEqual([]);
    expect(run.serverRuns()).toBe(0);
    run.pipelineFailed(SERVER);
    const red = await run.service.rerun(run.input, failed, await run.service.namedByPipeline(run.input));
    expect(red.map((item) => item.command)).toEqual([SERVER]);
    expect(run.serverRuns()).toBe(1);
  });
});

describe('a read-only copy of the run', () => {
  it('is mounted for the checks to read, but its commands are never run or counted', async () => {
    const made = setup({ writes: true, config: { ...manifest, checks: entries } });
    const copy = makeRepo({ '.swarmloop.json': JSON.stringify({ ...manifest, checks: entries }) });
    const mounts = [...made.input.mounts, { hostPath: copy, containerPath: '/work/legacy', scratch: true }];
    const done = await made.service.check({ ...made.input, mounts });
    expect(done).toEqual({ passed: 3, total: 3, flaky: [], trees: expect.any(Object) });
    // A command's own repository is its first mount, so no command of the copy starts, while the copy is mounted beside the others.
    expect(made.spawned.some((launch) => launch.mounts[0]?.hostPath === copy)).toBe(false);
    expect(made.spawned.some((launch) => launch.mounts.some((mount) => mount.hostPath === copy))).toBe(true);
  });
});
