import { writeFileSync } from 'fs';
import { basename, join } from 'path';
import { resolveRepoRoot } from '../../config/env/repo-root';
import { readCheckOutput } from '../../core/output/check-output';
import type { RunEntity } from '../../history/entities';
import type { SampleDraft } from '../../history/visits/visit';
import type { SandboxLaunch } from '../../sandbox/launch/launch';
import { RendererUnavailable } from '../../sandbox/render/renderer-unavailable';
import type { BrowserRunner } from '../checks/browser/check-run';
import { commitFiles, runGit, writeFiles } from '../../git/repo.spec-helpers';
import { copiedRepo, sharedRepo } from './repo.spec-helpers';
import { ENVIRONMENT, RequiredCheckFailed, RequiredCheckRepeated } from './environments';
import { servicesFakes } from '../checks/check-pool.spec-helpers';
import { keptNeedsFake, manifest, setup } from './environments.spec-helpers';

describe('ProjectEnvironments', () => {
  it('requires a trusted base before rebuilding a legacy Dockerfile environment', async () => {
    const { service, input, stored, spawned } = setup();
    stored.push({
      kind: ENVIRONMENT,
      body: JSON.stringify({
        repo: input.mounts[0].hostPath.split('/').at(-1),
        config: { dockerfile: 'Dockerfile', checks: [], cache: [] },
      }),
    });
    await expect(service.prepare(input)).rejects.toThrow('Rebase this run');
    expect(spawned).toHaveLength(0);
  });

  it('freezes the initial revision and skips absent environments without hiding another repository', async () => {
    const { service, input, stored, records } = setup({ writes: true });
    const absent = sharedRepo({ 'README.md': 'x\n' });
    const mounts = [{ hostPath: absent, containerPath: '/work/empty' }, ...input.mounts];
    const base = runGit(input.mounts[0].hostPath, ['rev-parse', 'HEAD']).trim();
    await service.prepare({ ...input, mounts });
    expect(records().at(-1)?.ref).toBe(base);
    commitFiles(input.mounts[0].hostPath, { '.swarmloop.json': JSON.stringify({ ...manifest, checks: ['true'] }) });
    expect(await service.prepare({ ...input, mounts })).not.toBeNull();
    expect(records().at(-1)?.config.checks).toEqual(['npm test']);
    expect(stored.some((item) => item.body === 'null')).toBe(true);
  });

  it('returns null for a repository without an environment', async () => {
    const { service, input, spawned } = setup();
    const bare = { ...input, mounts: [{ hostPath: sharedRepo({ 'README.md': 'x\n' }), containerPath: '/work' }] };
    expect(await service.prepare(bare)).toBeNull();
    expect(spawned).toHaveLength(0);
  });

  it('prepares the project image with the CLI volume, the image PATH, its caches and the certificates', async () => {
    const { service, input } = setup();
    const prepared = await service.prepare(input);
    expect(prepared?.launch).toMatchObject({
      image: 'node:22-bookworm-slim',
      cliVolume: 'swarmloop-cli-codex-0123456789ab',
      path: '/usr/local/bin:/usr/bin:/bin',
      certFile: true,
    });
    expect(prepared?.launch?.caches.map((cache) => cache.containerPath)).toEqual(['/home/sandbox/.npm']);
    expect(prepared?.record.config.checks).toEqual(['npm test']);
  });

  it('builds the CLI volume and runs the setup for the runtime of the agent, not the global RUNTIME', async () => {
    const { service, input, spawned } = setup({ RUNTIME: 'claude' });
    const prepared = await service.prepare({ ...input, runtime: 'codex' });
    expect(prepared?.launch?.cliVolume).toBe('swarmloop-cli-codex-0123456789ab');
    expect(spawned.map((launch) => launch.runtime)).toEqual(['codex']);
    expect((await service.prepare({ ...input, runtime: 'claude' }))?.launch?.cliVolume).toBe(
      'swarmloop-cli-claude-0123456789ab',
    );
  });

  it('uses the image CA bundle when it has one', async () => {
    const { service, input } = setup({ probe: 'certs=yes\nv1\n' });
    expect((await service.prepare(input))?.launch?.certFile).toBe(false);
  });

  it('runs the setup once, in the project image, without a model key, and keeps its result', async () => {
    const { service, input, spawned, records } = setup();
    await service.prepare(input);
    await service.prepare({ ...input, step: 'implement-improve' });
    expect(spawned).toHaveLength(1);
    expect(spawned[0]?.project?.shell).toBe('npm ci');
    expect(spawned[0]?.command).toEqual([]);
    expect(spawned[0]?.env).toBeUndefined();
    expect(spawned[0]?.allowHosts).toEqual(expect.arrayContaining(['registry.npmjs.org', 'github.com', 'nodejs.org']));
    expect(records().at(-1)?.setup).toMatchObject({ command: 'npm ci', exitCode: 0 });
    expect(records().at(-1)?.setup?.tail).toContain('added 12 packages');
  });

  it('adds the manifest hosts to the setup and gives the checks none', async () => {
    const config = { ...manifest, hosts: { setup: ['pub.dev', 'storage.googleapis.com'], agent: ['pub.dev'] } };
    const { service, input, spawned } = setup({ config });
    await service.check(input);
    expect(spawned[0]?.allowHosts).toEqual(
      expect.arrayContaining(['registry.npmjs.org', 'github.com', 'pub.dev', 'storage.googleapis.com']),
    );
    expect(spawned[0]?.manifestHosts?.hosts).toEqual(['pub.dev', 'storage.googleapis.com']);
    expect(spawned[1]?.allowHosts).toEqual([]);
    expect(spawned[1]?.manifestHosts).toBeUndefined();
  });

  it('stops at prepare on a manifest host above the ceiling', async () => {
    const config = { ...manifest, hosts: { setup: ['gitlab.com'] } };
    const { service, input, spawned } = setup({ config });
    await expect(service.prepare(input)).rejects.toThrow('.swarmloop.json: hosts.setup: gitlab.com is a code host');
    expect(spawned).toHaveLength(0);
  });

  it('gives no launch a host that only the worktree manifest names', async () => {
    const { service, input, spawned } = setup({ writes: true });
    writeFiles(input.mounts[0]?.hostPath ?? '', {
      '.swarmloop.json': JSON.stringify({ ...manifest, hosts: { setup: ['pub.dev'] } }),
    });
    await service.prepare(input);
    expect(spawned[0]?.allowHosts).not.toContain('pub.dev');
    expect(spawned[0]?.manifestHosts).toBeUndefined();
  });

  it('stops on a failed setup and retries it on the next attempt', async () => {
    const { service, input, spawned, records } = setup({ setupCode: 1 });
    await expect(service.prepare(input)).rejects.toThrow('environment setup failed (exit 1)');
    await expect(service.prepare(input)).rejects.toThrow('environment setup failed (exit 1)');
    expect(spawned).toHaveLength(2);
    expect(records().at(-1)?.setup?.tail).toContain('npm warn old');
  });

  it('runs required checks without model credentials and records actual exit codes', async () => {
    const { service, input, spawned, stored } = setup();
    await service.check(input);
    expect(spawned.map((launch) => launch.project?.shell)).toEqual(['npm ci', 'npm test']);
    expect(spawned[1]?.allowHosts).toEqual([]);
    expect(spawned[1]?.env).toBeUndefined();
    expect(JSON.parse(stored.find((document) => document.kind === 'checks')!.body)).toMatchObject({
      command: 'npm test',
      exitCode: 0,
    });
  });

  it('stops at the first failed check and leaves feedback for the next implementation attempt', async () => {
    const { service, input, spawned, stored } = setup({
      checkCode: 2,
      config: { ...manifest, checks: ['php test.php', 'python3 test.py'] },
    });
    const error = await service.check(input).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(RequiredCheckFailed);
    const shells = spawned.map((launch) => launch.project?.shell);
    expect(shells[0]).toBe('npm ci');
    expect(shells.slice(1).sort()).toEqual(['php test.php', 'python3 test.py']);
    expect((error as Error).message).toContain('php test.php');
    // The notes and the tree of the return are the checks step's to store, as it closes the return.
    expect(stored.map((document) => document.kind)).not.toContain('return');
    expect(stored.map((document) => document.kind)).not.toContain('checks_tree');
  });

  it('uses each repository image and checks instead of reusing the first environment', async () => {
    const { service, input, spawned } = setup();
    const other = sharedRepo({
      '.swarmloop.json': JSON.stringify({ version: 1, image: 'python:3.12', checks: ['python3 -m unittest'] }),
    });
    const mounts = [...input.mounts, { hostPath: other, containerPath: '/work/other' }];
    await service.check({ ...input, mounts });
    const shells = spawned.map((launch) => launch.project?.shell);
    expect(shells[0]).toBe('npm ci');
    expect(shells.slice(1).sort()).toEqual(['npm test', 'python3 -m unittest']);
    const byShell = (shell: string) => spawned.find((launch) => launch.project?.shell === shell);
    expect(byShell('python3 -m unittest')?.project?.image).toBe('python:3.12');
    expect(byShell('python3 -m unittest')?.mounts[0]?.hostPath).toBe(other);
    expect(byShell('npm test')?.project?.image).toBe(manifest.image);
    expect(byShell('npm test')?.mounts[0]?.hostPath).toBe(input.mounts[0]?.hostPath);
    await service.check({ ...input, mounts });
    expect(spawned.filter((launch) => launch.project?.shell === 'npm ci')).toHaveLength(1);
  });

  it('does not accept checks that rewrite the project after testing it', async () => {
    const { service, input } = setup({
      writes: true,
      onCheck: (repo) => writeFileSync(join(repo, 'changed.py'), 'print(2)\n'),
    });
    const error = await service.check(input).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(RequiredCheckFailed);
    expect((error as Error).message).toContain('rerun the checks');
  });

  it('keeps the config the run started with', async () => {
    const { service, input, records } = setup();
    await service.prepare(input);
    const first = records().length;
    await service.prepare(input);
    expect(records()).toHaveLength(first);
  });

  it('says what to use when the CLI does not start in the image', async () => {
    const { service, input } = setup({
      config: { version: 1, image: 'node:22-alpine' },
      probe: new Error("env: can't execute 'bash': No such file or directory"),
    });
    await expect(service.prepare(input)).rejects.toThrow(
      /node:22-alpine: the codex CLI does not start there .*bash.*Debian or Ubuntu/,
    );
  });

  describe('the checks gate on unchanged files', () => {
    const ran = (spawned: SandboxLaunch[]) => spawned.filter((launch) => launch.project?.shell === 'npm test').length;
    const checkDocs = (stored: { kind: string; body: string }[]) =>
      stored.filter((item) => item.kind === 'checks').map((item) => JSON.parse(item.body) as Record<string, unknown>);

    it('skips a second check on the same files with one skipped document and a log line', async () => {
      const { service, input, spawned, stored, live } = setup();
      await service.check(input);
      await service.check({ ...input, step: 'implement-improve' });
      expect(ran(spawned)).toBe(1);
      const tail = 'skipped: these checks passed on the same files in implement';
      expect(checkDocs(stored).at(-1)).toEqual({
        repo: expect.any(String),
        skipped: true,
        sameAs: 'implement',
        exitCode: 0,
        tail,
      });
      expect(checkDocs(stored)).toHaveLength(2);
      expect(live.log).toHaveBeenCalledWith({ key: 'r1', step: 'implement-improve', body: `${tail}\n` });
    });

    it.each([
      [
        'a tracked file changes',
        (repo: string) => writeFileSync(join(repo, '.swarmloop.json'), `${JSON.stringify(manifest)}\n`),
      ],
      ['an untracked file appears', (repo: string) => writeFileSync(join(repo, 'new.txt'), 'x\n')],
      [
        'HEAD moves',
        (repo: string) => {
          commitFiles(repo, { 'moved.txt': 'x\n' });
        },
      ],
    ])('runs all checks when %s', async (_name, change) => {
      const { service, input, spawned } = setup({ writes: true });
      await service.check(input);
      change(input.mounts[0].hostPath);
      await service.check(input);
      expect(ran(spawned)).toBe(2);
    });

    /** The whole-repository skip is gone, and the command is skipped on the pass of its own unchanged tree instead. */
    const skippedByItsOwnPass = (spawned: SandboxLaunch[], stored: { kind: string; body: string }[]) => {
      expect(ran(spawned)).toBe(1);
      const last = checkDocs(stored).at(-1);
      expect(last).toMatchObject({ skipped: true, command: 'npm test' });
      expect(last).not.toHaveProperty('sameAs');
    };

    it('does not skip the whole run when another mounted repository changes', async () => {
      const { service, input, spawned, stored } = setup();
      const other = copiedRepo({ 'README.md': 'x\n' });
      const mounts = [...input.mounts, { hostPath: other, containerPath: '/work/other' }];
      await service.check({ ...input, mounts });
      writeFileSync(join(other, 'edit.txt'), 'x\n');
      await service.check({ ...input, mounts });
      skippedByItsOwnPass(spawned, stored);
    });

    it('runs all checks when the image id differs', async () => {
      let id = 'sha256:a\n';
      const { service, input, spawned } = setup({ imageId: () => id });
      await service.check(input);
      id = 'sha256:b\n';
      await service.check(input);
      expect(ran(spawned)).toBe(2);
    });

    it('does not skip the whole run when the server revision differs', async () => {
      const { service, input, spawned, stored, env } = setup();
      env.SWARMLOOP_BUILD_REVISION = 'aaaaaaa';
      await service.check(input);
      env.SWARMLOOP_BUILD_REVISION = 'bbbbbbb';
      await service.check(input);
      skippedByItsOwnPass(spawned, stored);
    });

    it('stamps a pass with the generation and runs all checks again in the next generation', async () => {
      const { service, input, spawned, stored } = setup();
      input.run.generation = 0;
      await service.check(input);
      const pass = stored.find((item) => item.kind.startsWith('checks_pass:'));
      expect(JSON.parse(pass?.body ?? '{}')).toMatchObject({ generation: 0, fingerprint: expect.any(String) });
      input.run.generation = 1;
      await service.check(input);
      expect(ran(spawned)).toBe(2);
      expect(
        JSON.parse(stored.filter((item) => item.kind.startsWith('checks_pass:')).at(-1)?.body ?? '{}'),
      ).toMatchObject({
        generation: 1,
      });
    });

    it.each([
      ['a failed command', { checkCode: 2 }],
      ['a timeout', { checkCode: 124 }],
      [
        'a check that changes project files',
        { onCheck: (repo: string) => writeFileSync(join(repo, 'c.py'), `${Math.random()}\n`) },
      ],
    ])('stores no pass after %s, so the next check runs in full', async (_name, options) => {
      const { service, input, spawned, stored } = setup({ ...options, writes: true });
      await expect(service.check(input)).rejects.toThrow(RequiredCheckFailed);
      expect(stored.some((item) => item.kind.startsWith('checks_pass:'))).toBe(false);
      await expect(service.check(input)).rejects.toThrow(RequiredCheckFailed);
      expect(ran(spawned)).toBe(2);
    });

    it('throws RequiredCheckFailed with the failing command output', async () => {
      const { service, input } = setup({ checkCode: 3 });
      await expect(service.check(input)).rejects.toThrow(/: required check failed \(exit 3\):\n\$ npm test/);
    });
  });

  describe('a failed check that repeats', () => {
    const failures = (stored: { kind: string; body: string }[]) =>
      stored
        .filter((item) => item.kind.startsWith('checks_fail:'))
        .map((item) => JSON.parse(item.body) as Record<string, unknown>);

    it('stores the failed command, the fingerprint, the step and the time', async () => {
      const { service, input, stored } = setup({ checkCode: 2 });
      await expect(service.check(input)).rejects.not.toBeInstanceOf(RequiredCheckRepeated);
      expect(failures(stored)).toEqual([
        {
          command: 'npm test',
          fingerprint: expect.any(String),
          logs: { 'npm test': expect.stringContaining('exit 2') },
          step: 'implement',
          at: expect.any(String),
        },
      ]);
    });

    describe('a browser check that failed and then passes on the same files', () => {
      const browser = {
        ...manifest,
        screens: {
          serve: 'npm start',
          url: 'http://localhost:3000',
          pages: [{ name: 'home', path: '/', sizes: [{ width: 1440, height: 900 }] }],
        },
        checks: [{ run: 'npm run e2e', name: 'end to end', browser: true }],
      };

      it('is returned as a flaky pass with its failed and passed logs, and is no failure', async () => {
        let code = 2;
        const { service, input } = setup({ config: browser, checkExit: () => code });
        await expect(service.check(input)).rejects.toThrow(RequiredCheckFailed);
        code = 0;
        const done = await service.check(input);
        expect(done.flaky).toEqual([
          {
            repo: expect.any(String),
            test: 'end to end',
            failedLog: expect.stringContaining('exit 2'),
            passedLog: expect.stringContaining('$ npm run e2e'),
          },
        ]);
      });

      it('ends in the renderer wait, with no failure and no record of one, when the renderer went away', async () => {
        const browserRunner: BrowserRunner = async (_input, _repo, _entry, run) => ({
          ...(await run({ network: 'swarmloop-check-r1-1', env: [] })),
          rendererDown: 'connection refused',
        });
        const { service, input, stored } = setup({ config: browser, checkCode: 2, browser: browserRunner });
        await expect(service.check(input)).rejects.toBeInstanceOf(RendererUnavailable);
        expect(stored.map((item) => item.kind)).not.toContain('return');
        expect(failures(stored)).toEqual([]);
      });

      it('returns none when the failure was recorded under another server revision', async () => {
        let code = 2;
        const { service, input, env } = setup({ config: browser, checkExit: () => code });
        env.SWARMLOOP_BUILD_REVISION = 'aaaaaaa';
        await expect(service.check(input)).rejects.toThrow(RequiredCheckFailed);
        code = 0;
        env.SWARMLOOP_BUILD_REVISION = 'bbbbbbb';
        expect((await service.check(input)).flaky).toEqual([]);
      });

      it('returns none while the check still fails', async () => {
        const { service, input } = setup({ config: browser, checkCode: 2 });
        await expect(service.check(input)).rejects.toThrow(RequiredCheckFailed);
        await expect(service.check({ ...input, step: 'implement-improve' })).rejects.toThrow(RequiredCheckFailed);
      });
    });

    it('throws RequiredCheckRepeated for the same command on unchanged files and carries the notes of the failures', async () => {
      const { service, input } = setup({ checkCode: 2 });
      await expect(service.check(input)).rejects.toThrow(RequiredCheckFailed);
      const repeated = await service.check({ ...input, step: 'implement-improve' }).catch((caught: unknown) => caught);
      expect(repeated).toBeInstanceOf(RequiredCheckRepeated);
      expect((repeated as RequiredCheckRepeated).message).toBe(
        `${basename(input.mounts[0].hostPath)}: npm test failed again on unchanged files after a relaunch`,
      );
      expect((repeated as RequiredCheckRepeated).notes).toContain('required check failed (exit 2)');
    });

    it('throws a plain RequiredCheckFailed when the files changed in between', async () => {
      const { service, input } = setup({ checkCode: 2, writes: true });
      await expect(service.check(input)).rejects.toThrow(RequiredCheckFailed);
      writeFileSync(join(input.mounts[0].hostPath, 'new.txt'), 'x\n');
      await expect(service.check(input)).rejects.not.toBeInstanceOf(RequiredCheckRepeated);
    });

    it('throws a plain RequiredCheckFailed when the server revision changed in between', async () => {
      const { service, input, env } = setup({ checkCode: 2 });
      env.SWARMLOOP_BUILD_REVISION = 'aaaaaaa';
      await expect(service.check(input)).rejects.toThrow(RequiredCheckFailed);
      env.SWARMLOOP_BUILD_REVISION = 'bbbbbbb';
      await expect(service.check({ ...input, step: 'implement-improve' })).rejects.not.toBeInstanceOf(
        RequiredCheckRepeated,
      );
    });

    it('throws a plain RequiredCheckFailed when another command failed on the same files', async () => {
      const { service, input, stored } = setup({ checkCode: 2 });
      await expect(service.check(input)).rejects.toThrow(RequiredCheckFailed);
      const [first] = failures(stored);
      stored.push({
        kind: stored.find((item) => item.kind.startsWith('checks_fail:'))!.kind,
        body: JSON.stringify({ ...first, command: 'npm run lint' }),
      });
      await expect(service.check(input)).rejects.not.toBeInstanceOf(RequiredCheckRepeated);
    });

    it('writes nothing on a pass', async () => {
      const { service, input, stored } = setup();
      await service.check(input);
      expect(failures(stored)).toEqual([]);
    });
  });
});

describe('ProjectEnvironments checks', () => {
  const twelve = Array.from({ length: 12 }, (_, index) => `npm run check-${index}`);
  const failing = new Set([twelve[3], twelve[7], twelve[11]]);

  it('runs every command and returns once with all failed commands named', async () => {
    const { service, input, spawned, rows } = setup({
      config: { ...manifest, checks: twelve },
      checkExit: (command) => (failing.has(command) ? 1 : 0),
    });
    const error = await service.check(input).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(RequiredCheckFailed);
    expect(error).not.toBeInstanceOf(RequiredCheckRepeated);
    expect(spawned.filter((launch) => launch.allowHosts.length === 0)).toHaveLength(12);
    const { message } = error as Error;
    for (const command of failing) {
      expect(message).toContain(`$ ${command}`);
    }
    expect(message.match(/required check failed \(exit 1\)/g)).toHaveLength(3);
    expect(rows.filter((row) => row.status === 'failed').map((row) => row.command)).toEqual([...failing]);
    expect(rows.filter((row) => row.status === 'passed')).toHaveLength(9);
  });

  it('carries the failed commands as data on RequiredCheckFailed', async () => {
    const { service, input } = setup({
      config: { ...manifest, checks: ['npm test', 'npm run lint'] },
      checkExit: (command) => (command === 'npm run lint' ? 1 : 0),
    });
    const error = (await service.check(input).catch((caught: unknown) => caught)) as RequiredCheckFailed;
    expect(error.failed).toEqual([
      {
        repo: basename(input.mounts[0].hostPath),
        command: 'npm run lint',
        tail: expect.stringContaining('$ npm run lint') as string,
      },
    ]);
  });

  describe('rerun', () => {
    const commands = ['npm test', 'npm run lint', 'npm run types'];
    const config = { ...manifest, checks: commands };

    it('runs only the named commands the project still lists, and records nothing', async () => {
      const { service, input, spawned, stored, rows } = setup({ config });
      const repo = basename(input.mounts[0].hostPath);
      await service.prepare(input);
      const known = { rows: rows.length, stored: stored.length, spawned: spawned.length };
      const red = await service.rerun(input, [
        { repo, command: 'npm run lint', tail: '' },
        { repo, command: 'npm run removed', tail: '' },
        { repo: 'other-repo', command: 'npm test', tail: '' },
      ]);
      expect(red).toEqual([]);
      expect(spawned.slice(known.spawned).map((launch) => launch.project?.shell)).toEqual(['npm run lint']);
      expect(spawned.at(-1)?.allowHosts).toEqual([]);
      expect({ rows: rows.length, stored: stored.length }).toEqual({ rows: known.rows, stored: known.stored });
    });

    it('leaves a browser check to the checks step, which alone gives it the renderer and the app', async () => {
      const entries = [{ run: 'npm run e2e', browser: true }, 'npm run lint'];
      const screens = {
        serve: 'npm start',
        url: 'http://localhost:3000',
        pages: [{ name: 'home', path: '/', sizes: [{ width: 1440, height: 900 }] }],
      };
      const { service, input, spawned } = setup({ config: { ...manifest, screens, checks: entries }, checkCode: 1 });
      const repo = basename(input.mounts[0].hostPath);
      await service.prepare(input);
      const known = spawned.length;
      const red = await service.rerun(input, [
        { repo, command: 'npm run e2e', tail: '' },
        { repo, command: 'npm run lint', tail: '' },
      ]);
      expect(spawned.slice(known).map((launch) => launch.project?.shell)).toEqual(['npm run lint']);
      expect(red.map((item) => item.command)).toEqual(['npm run lint']);
    });

    it('runs a named command in a numbered check place', async () => {
      const { service, input, spawned } = setup({ config });
      const repo = basename(input.mounts[0].hostPath);
      await service.prepare(input);
      const known = spawned.length;
      await service.rerun(input, [{ repo, command: 'npm run lint', tail: '' }]);
      expect(spawned.slice(known).map((launch) => launch.checkPlace)).toEqual([0]);
    });

    it('runs a named command on the cores its entry names', async () => {
      const entries = [{ run: 'npm run lint', cores: 2 }, 'npm test'];
      const { service, input, spawned } = setup({
        config: { ...manifest, checks: entries },
        machine: { cpus: 8, memoryBytes: 16 * 1024 ** 3 },
      });
      const repo = basename(input.mounts[0].hostPath);
      await service.prepare(input);
      const known = spawned.length;
      await service.rerun(input, [
        { repo, command: 'npm run lint', tail: '' },
        { repo, command: 'npm test', tail: '' },
      ]);
      expect(spawned.slice(known).map((launch) => launch.cpuSlice)).toEqual([
        { cores: [0, 1] },
        { cores: [0, 1, 2, 3] },
      ]);
    });

    it('returns the commands that are still red with their new tail', async () => {
      const { service, input } = setup({
        config,
        checkExit: (command) => (command === 'npm run types' ? 1 : 0),
      });
      const repo = basename(input.mounts[0].hostPath);
      const red = await service.rerun(
        input,
        commands.map((command) => ({ repo, command, tail: 'old' })),
      );
      expect(red).toEqual([
        { repo, command: 'npm run types', tail: expect.stringContaining('$ npm run types') as string },
      ]);
    });
  });

  describe("with the project's services", () => {
    const services = { compose: 'compose.yaml', use: { db: {} } };
    const manifestFile = (config: unknown) => ({ '.swarmloop.json': JSON.stringify(config) });

    it('starts the services the changed files name, read at the tree of those files, beside a check command', async () => {
      const beside = servicesFakes();
      const { service, input, spawned } = setup({ writes: true, beside });
      await service.prepare(input);
      writeFiles(input.mounts[0].hostPath, manifestFile({ ...manifest, services }));
      await service.check(input);
      expect(beside.started).toHaveLength(1);
      expect(beside.started[0]).toMatchObject({
        services,
        repo: { path: input.mounts[0].hostPath, commit: expect.stringMatching(/^[0-9a-f]{40}$/) as string },
      });
      const check = spawned.find((launch) => launch.project?.shell === 'npm test');
      expect(check).toMatchObject({ network: 'swarmloop-check-r1-1', project: { services: expect.anything() } });
      expect(beside.events).toEqual(['network up', 'services up', 'services down', 'network down']);
    });

    it('starts none when the changed files drop the services the base names', async () => {
      const beside = servicesFakes();
      const { service, input, spawned } = setup({ writes: true, beside, config: { ...manifest, services } });
      await service.prepare(input);
      writeFiles(input.mounts[0].hostPath, manifestFile(manifest));
      await service.check(input);
      expect(beside.events).toEqual([]);
      expect(spawned.find((launch) => launch.project?.shell === 'npm test')?.network).toBeUndefined();
    });

    it('loads the kept needs of every check and service of a pass once, and a second pass finds them held', async () => {
      const needs = keptNeedsFake();
      const checks = ['npm test', { run: 'npm run lint', name: 'lint' }];
      const { service, input } = setup({
        writes: true,
        beside: servicesFakes(),
        keptNeeds: needs,
        config: { ...manifest, checks, services: { compose: 'compose.yaml', use: { db: {}, cache: {} } } },
      });
      const repository = basename(input.mounts[0].hostPath);
      await service.prepare(input);
      const setups = needs.loaded.length;
      await service.check(input);
      expect(needs.loaded.slice(setups)).toEqual([
        { repository, kind: 'check', name: 'npm test' },
        { repository, kind: 'check', name: 'lint' },
        { repository, kind: 'service', name: 'db' },
        { repository, kind: 'service', name: 'cache' },
      ]);
      await service.check(input);
      expect(needs.loaded).toHaveLength(setups + 4);
    });

    it('loads the kept needs of a rerun once, and waits for the memory of the command and its services', async () => {
      const GB = 1024 ** 3;
      const needs = keptNeedsFake();
      const beside = servicesFakes();
      const { service, input, sandbox, spawned, live } = setup({
        writes: true,
        beside,
        keptNeeds: needs,
        config: { ...manifest, services: { compose: 'compose.yaml', use: { db: {}, cache: {} } } },
      });
      const repository = basename(input.mounts[0].hostPath);
      await service.prepare(input);
      const known = { loaded: needs.loaded.length, spawned: spawned.length };
      // 4 GB of room, 3 GB of it taken: the check (1 GB) and its two services (1 GB each) need 3 GB.
      sandbox.room.useSize(() => ({ totalBytes: 4 * GB, cpus: 8 }));
      sandbox.room.enter('other', { memoryBytes: 3 * GB, cpus: 0 }, 'agent');
      const waiting = new Promise<void>((resolve) =>
        live.log.mockImplementation((line: { body: string }) => line.body.includes('waiting for memory') && resolve()),
      );
      const again = service.rerun(input, [{ repo: repository, command: 'npm test', tail: '' }]);
      await waiting;
      expect(needs.loaded.slice(known.loaded)).toEqual([
        { repository, kind: 'check', name: 'npm test' },
        { repository, kind: 'service', name: 'db' },
        { repository, kind: 'service', name: 'cache' },
      ]);
      expect(live.log).toHaveBeenCalledWith({
        key: 'r1',
        step: 'implement',
        body: 'waiting for memory: needs 3.0 GB, 1.0 GB free\n',
      });
      expect(spawned).toHaveLength(known.spawned);
      expect(beside.started).toHaveLength(0);
      sandbox.room.leave('other');
      await again;
      expect(spawned.at(-1)).toMatchObject({ project: { shell: 'npm test' } });
      expect(beside.started).toHaveLength(1);
      expect(beside.started[0].start).toEqual(expect.any(String));
    });

    it('runs a command again inside the start its step holds, though it does not fit beside it, and leaves that start', async () => {
      const GB = 1024 ** 3;
      const beside = servicesFakes();
      const { service, input, sandbox, spawned } = setup({
        writes: true,
        beside,
        keptNeeds: keptNeedsFake(),
        config: { ...manifest, services: { compose: 'compose.yaml', use: { db: {}, cache: {} } } },
      });
      const repository = basename(input.mounts[0].hostPath);
      await service.prepare(input);
      const known = spawned.length;
      // The step's agent and services hold 3 of the 4 GB; the check and its two services need 3 GB more.
      sandbox.room.useSize(() => ({ totalBytes: 4 * GB, cpus: 8 }));
      sandbox.room.enter('step', { memoryBytes: 3 * GB, cpus: 0 }, 'agent');
      await service.rerun({ ...input, heldStart: 'step' }, [{ repo: repository, command: 'npm test', tail: '' }]);
      expect(spawned.slice(known)).toHaveLength(1);
      expect(beside.started[0].start).toBe('step');
      expect(sandbox.room.has('step')).toBe(true);
    });

    it('runs a command that failed again beside the services of the changed files', async () => {
      const beside = servicesFakes();
      const { service, input, spawned } = setup({ writes: true, beside, config: { ...manifest, services } });
      const repo = basename(input.mounts[0].hostPath);
      await service.prepare(input);
      const known = spawned.length;
      await service.rerun(input, [{ repo, command: 'npm test', tail: '' }]);
      expect(spawned.slice(known)).toHaveLength(1);
      expect(spawned.at(-1)).toMatchObject({ network: 'swarmloop-check-r1-1', project: { shell: 'npm test' } });
      expect(spawned.at(-1)?.project?.services).toBeDefined();
      expect(beside.events).toEqual(['network up', 'services up', 'services down', 'network down']);
    });
  });

  it('never has more check containers alive than CHECKS_PARALLEL', async () => {
    const { service, input, alive } = setup({ config: { ...manifest, checks: twelve }, holdChecks: true });
    await service.check(input);
    expect(alive.max).toBe(3);
  });

  it.each([
    ['name no cores, which takes four each', undefined, 2],
    ['name three cores each', 3, 2],
    ['name one core each, which CHECKS_PARALLEL caps', 1, 3],
  ])('never has more check containers alive than fit on 8 CPUs when the checks %s', async (_label, cores, most) => {
    const checks = cores === undefined ? twelve : twelve.map((run) => ({ run, cores }));
    const { service, input, alive } = setup({
      config: { ...manifest, checks },
      holdChecks: true,
      machine: { cpus: 8, memoryBytes: 16 * 1024 ** 3 },
    });
    await service.check(input);
    expect(alive.max).toBe(most);
  });

  it('numbers the commands of every repository and keeps their rows', async () => {
    const { service, input, rows } = setup({ config: { ...manifest, checks: ['npm test', 'npm run lint'] } });
    await service.check({ ...input, run: { id: 4, activeAttempt: 'a1' } as RunEntity });
    expect(
      rows.map((row) => [row.runId, row.attemptId, row.commandIndex, row.command, row.status, row.exitCode]),
    ).toEqual([
      [4, 'a1', 0, 'npm test', 'passed', 0],
      [4, 'a1', 1, 'npm run lint', 'passed', 0],
    ]);
  });

  it('marks the commands of a repository skipped when they passed on the same files', async () => {
    const { service, input, rows, spawned } = setup();
    await service.check(input);
    const before = spawned.length;
    await service.check(input);
    expect(spawned).toHaveLength(before);
    expect(rows.at(-1)).toMatchObject({ status: 'skipped', skipped: 1 });
  });

  describe('commands with a name and paths', () => {
    const entries = [
      'npm test server',
      { run: 'npm run e2e', name: 'end to end' },
      { run: 'npm test --prefix server', name: 'server tests', paths: ['server/'] },
    ];
    const withDashboard = [
      ...entries,
      { run: 'npm test --prefix dashboard', name: 'dashboard tests', paths: ['dashboard/'] },
    ];

    it('names a string entry by its label and an object entry by its name', async () => {
      const { service, input, rows } = setup({ config: { ...manifest, checks: entries } });
      await service.check(input);
      expect(rows.map((row) => [row.command, row.name])).toEqual([
        ['npm test server', 'npm test server'],
        ['npm run e2e', 'end to end'],
        ['npm test --prefix server', 'server tests'],
      ]);
    });

    it('skips a command whose paths the diff does not touch and counts it as passed', async () => {
      const { service, input, rows, spawned, stored, live } = setup({
        writes: true,
        config: { ...manifest, checks: withDashboard },
      });
      writeFiles(input.mounts[0].hostPath, { 'dashboard/app.ts': 'x\n' });
      const done = await service.check(input);
      expect(done).toEqual({ passed: 4, total: 4, flaky: [] });
      expect(rows.map((row) => [row.commandIndex, row.status])).toEqual([
        [0, 'passed'],
        [1, 'passed'],
        [2, 'skipped'],
        [3, 'passed'],
      ]);
      expect(spawned.filter((launch) => launch.allowHosts.length === 0)).toHaveLength(3);
      const tail = 'no change under server/';
      expect(stored.map((item) => item.body).some((body) => body.includes(`"tail":"${tail}"`))).toBe(true);
      expect(live.log).toHaveBeenCalledWith(expect.objectContaining({ body: `server tests: ${tail}\n` }));
      const skipped = stored.find((item) => item.kind === 'checks_skipped:' + basename(input.mounts[0].hostPath));
      expect(JSON.parse(skipped?.body ?? '{}')).toMatchObject({ names: ['server tests'] });
    });

    it('runs a command when the diff touches its paths, tracked or untracked', async () => {
      const untracked = setup({ writes: true, config: { ...manifest, checks: entries } });
      writeFiles(untracked.input.mounts[0].hostPath, { 'server/src/x.ts': 'x\n' });
      await untracked.service.check(untracked.input);
      expect(untracked.rows.at(-1)?.status).toBe('passed');

      const tracked = setup({ writes: true, config: { ...manifest, checks: entries } });
      const repo = tracked.input.mounts[0].hostPath;
      commitFiles(repo, { 'server/a.ts': 'a\n' });
      writeFiles(repo, { 'server/a.ts': 'b\n' });
      await tracked.service.check(tracked.input);
      expect(tracked.rows.at(-1)?.status).toBe('passed');
    });

    it('runs a command that the last return named although its paths are untouched', async () => {
      const { service, input, rows } = setup({ writes: true, config: { ...manifest, checks: withDashboard } });
      const repo = basename(input.mounts[0].hostPath);
      writeFiles(input.mounts[0].hostPath, { 'dashboard/app.ts': 'x\n' });
      await service.check(input, [{ repo, command: 'npm test --prefix server', tail: '' }]);
      expect(rows.at(-1)?.status).toBe('passed');
    });

    it('replaces the stored skips when a later visit runs the command', async () => {
      const { service, input, stored } = setup({ writes: true, config: { ...manifest, checks: entries } });
      const kind = `checks_skipped:${basename(input.mounts[0].hostPath)}`;
      await service.check(input);
      expect(JSON.parse(stored.filter((item) => item.kind === kind).at(-1)?.body ?? '{}').names).toEqual([
        'server tests',
      ]);
      writeFiles(input.mounts[0].hostPath, { 'server/src/x.ts': 'x\n' });
      await service.check(input);
      expect(JSON.parse(stored.filter((item) => item.kind === kind).at(-1)?.body ?? '{}').names).toEqual([]);
    });

    it('lets the fingerprint skip win over the paths', async () => {
      const { service, input, rows, spawned } = setup({ config: { ...manifest, checks: entries } });
      await service.check(input);
      const before = spawned.length;
      await service.check(input);
      expect(spawned).toHaveLength(before);
      expect(rows.slice(-3).map((row) => row.status)).toEqual(['skipped', 'skipped', 'skipped']);
    });
  });

  it('writes the full output of a long command to its own file', async () => {
    const { service, input, root } = setup({ checkLines: 50_000 });
    await service.check({ ...input, run: { id: 1, activeAttempt: 'attempt-1' } as RunEntity });
    const text = await readCheckOutput(resolveRepoRoot(root, __dirname), 'r1', 'implement', 'attempt-1', 0);
    expect(text?.split('\n').filter((line) => line.startsWith('line '))).toHaveLength(50_000);
  });

  it('samples the setup container and every check container with their source', async () => {
    const { service, input } = setup({ config: { ...manifest, checks: ['npm test', 'npm run lint'] } });
    const samples: SampleDraft[] = [];
    await service.check({ ...input, samples });
    expect(samples.map((sample) => sample.source).sort()).toEqual(['0', '1', 'setup']);
    expect(samples[0]).toMatchObject({ cpuPercent: 5, rssBytes: 1024 });
  });
});
