import { createHash } from 'crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { StepStopped } from '../../agent/run/step-stopped';
import { haltReason } from '../../core/errors/halted-runs';
import { SwarmloopError } from '../../core/errors/swarmloop-error';
import type { TailKeeper } from '../../core/output/run-logs';
import type { DockerRunner } from '../../sandbox/sandbox.service';
import { commitFiles, makeRepo, runGit } from '../../git/repo.spec-helpers';
import { settleAfterHalt } from '../../testing/halt-clock.spec-helpers';
import { clearGitFaults, distrustGit } from '../../testing/git-fault.spec-helpers';
import type { EnvironmentConfig } from './manifest-types';
import {
  type BuildOptions,
  DEFAULT_PATH,
  ImageBuildFailed,
  imagePath,
  resolveProjectImage as buildImage,
  SourceUnreadable,
} from './project-image';

import type * as GitFault from '../../testing/git-fault.spec-helpers';

jest.mock('child_process', () =>
  jest.requireActual<typeof GitFault>('../../testing/git-fault.spec-helpers').faultyChildProcess(),
);

type BuildConfig = Parameters<typeof buildImage>[3];

/** The whole output of a failed build is kept as it is, unless a test gives its own keep. */
const keepWhole: TailKeeper = (_what, text) => Promise.resolve(text);

function resolveProjectImage(
  docker: DockerRunner,
  repo: string,
  project: string,
  config: BuildConfig,
  ref = 'HEAD',
  options?: BuildOptions,
): Promise<string> {
  return buildImage(docker, repo, project, config, ref, keepWhole, options);
}

/** What a `buildx build` read: its flags, the Dockerfile and the context folder, and the folders of named contexts by name. */
interface Built {
  args: string[];
  file: string;
  context: string;
  contextExists: boolean;
  content: string;
  contextFiles: Record<string, string[]>;
}

/** The value of a flag: the argument after it. */
function valueAfter(args: string[], flag: string): string {
  return args[args.indexOf(flag) + 1] ?? '';
}

/** The folders a `--build-context name=<folder>` names, by name, with the files each holds. */
function contextFilesOf(args: string[]): Record<string, string[]> {
  return Object.fromEntries(
    args.flatMap((arg, index): [string, string[]][] => {
      if (args[index - 1] !== '--build-context') {
        return [];
      }
      const at = arg.indexOf('=');
      const value = arg.slice(at + 1);
      return existsSync(value) ? [[arg.slice(0, at), readdirSync(value).sort()]] : [];
    }),
  );
}

function describeBuild(args: string[]): Built {
  const file = valueAfter(args, '-f');
  const context = args.at(-1) ?? '';
  return {
    args,
    file,
    context,
    contextExists: existsSync(context) && existsSync(file) && existsSync(dirname(file)),
    content: existsSync(file) ? readFileSync(file, 'utf8') : '',
    contextFiles: contextFilesOf(args),
  };
}

function fakeDocker(local: string[] = [], listed: string[] = []) {
  const images = new Set(local);
  const calls: string[][] = [];
  const built: Built[] = [];
  const docker: DockerRunner = (args) => {
    calls.push(args);
    const [first, second] = args;
    if (first === 'image' && second === 'inspect') {
      return images.has(args.at(-1) ?? '') ? Promise.resolve('[]') : Promise.reject(new Error('No such image'));
    }
    if (first === 'image' && second === 'ls') {
      return Promise.resolve(listed.join('\n'));
    }
    if (first === 'buildx' && second === 'build') {
      images.add(valueAfter(args, '-t'));
      built.push(describeBuild(args));
    }
    if (first === 'pull') {
      images.add(args[1] ?? '');
    }
    return Promise.resolve('');
  };
  return { docker, calls, built, count: (verb: string) => calls.filter((call) => call[0] === verb).length };
}

const own: EnvironmentConfig = {
  source: '.swarmloop.json',
  dockerfile: '.swarmloop/Dockerfile',
  context: '.swarmloop',
  cache: [],
  checks: [],
};

describe('resolveProjectImage', () => {
  it('builds the explicit trusted revision even when the feature Dockerfile differs', async () => {
    const repo = makeRepo({ '.swarmloop/Dockerfile': 'FROM node:22\n' });
    const base = runGit(repo, ['rev-parse', 'HEAD']).trim();
    commitFiles(repo, { '.swarmloop/Dockerfile': 'FROM untrusted-feature\n' });
    const fake = fakeDocker();
    await resolveProjectImage(fake.docker, repo, 'demo', own, base);
    expect(fake.built[0]?.content).toBe('FROM node:22\n');
  });
  it('pulls a named image only when it is missing', async () => {
    const config: EnvironmentConfig = { source: 'x', image: 'node:22', cache: [], checks: [] };
    const missing = fakeDocker();
    expect(await resolveProjectImage(missing.docker, makeRepo(), 'demo', config)).toBe('node:22');
    expect(missing.count('pull')).toBe(1);
    const present = fakeDocker(['node:22']);
    await resolveProjectImage(present.docker, makeRepo(), 'demo', config);
    expect(present.count('pull')).toBe(0);
  });

  it('builds once per content and builds again when a file in the context changes', async () => {
    const repo = makeRepo({ '.swarmloop/Dockerfile': 'FROM node:22\n', '.swarmloop/a.sh': 'one\n', 'src/x.ts': 'x\n' });
    const fake = fakeDocker();
    const first = await resolveProjectImage(fake.docker, repo, 'My App', own);
    expect(first).toMatch(/^swarmloop-env-my-app:[0-9a-f]{12}$/);
    expect(fake.built[0]?.contextExists).toBe(true);
    expect(await resolveProjectImage(fake.docker, repo, 'My App', own)).toBe(first);
    commitFiles(repo, { 'src/x.ts': 'changed\n' });
    expect(await resolveProjectImage(fake.docker, repo, 'My App', own)).toBe(first);
    commitFiles(repo, { '.swarmloop/a.sh': 'two\n' });
    expect(await resolveProjectImage(fake.docker, repo, 'My App', own)).not.toBe(first);
    expect(fake.count('buildx')).toBe(2);
  });

  it('keeps the tag of a project image with no options: a hash of its context tree, Dockerfile path and blob, reused once built', async () => {
    const repo = makeRepo({ '.swarmloop/Dockerfile': 'FROM node:22\n' });
    const tree = runGit(repo, ['rev-parse', 'HEAD:.swarmloop']).trim();
    const blob = runGit(repo, ['rev-parse', 'HEAD:.swarmloop/Dockerfile']).trim();
    const content = createHash('sha256').update(`${tree}\0.swarmloop/Dockerfile\0${blob}`).digest('hex').slice(0, 12);
    const fake = fakeDocker();
    expect(await resolveProjectImage(fake.docker, repo, 'demo', own)).toBe(`swarmloop-env-demo:${content}`);
    expect(await resolveProjectImage(fake.docker, repo, 'demo', own)).toBe(`swarmloop-env-demo:${content}`);
    expect(fake.count('buildx')).toBe(1);
  });

  it('builds a devcontainer whose context is the repository root', async () => {
    const repo = makeRepo({ '.devcontainer/Dockerfile': 'FROM php:8.3-cli\n', 'composer.json': '{}\n' });
    const fake = fakeDocker();
    const config: EnvironmentConfig = {
      source: '.devcontainer/devcontainer.json',
      dockerfile: '.devcontainer/Dockerfile',
      context: '.',
      cache: [],
      checks: [],
    };
    await resolveProjectImage(fake.docker, repo, 'demo', config);
    expect(fake.built).toHaveLength(1);
    expect(fake.built[0]?.contextExists).toBe(true);
  });

  it('keeps the two newest older tags', async () => {
    const repo = makeRepo({ '.swarmloop/Dockerfile': 'FROM x\n' });
    const fake = fakeDocker([], ['swarmloop-env-demo:aaa', 'swarmloop-env-demo:bbb', 'swarmloop-env-demo:ccc']);
    await resolveProjectImage(fake.docker, repo, 'demo', own);
    expect(fake.calls.filter((call) => call[0] === 'rmi').map((call) => call[1])).toEqual(['swarmloop-env-demo:ccc']);
  });

  it('says when the Dockerfile is not committed', async () => {
    await expect(resolveProjectImage(fakeDocker().docker, makeRepo(), 'demo', own)).rejects.toThrow(SwarmloopError);
  });
});

describe('build options', () => {
  it('builds with buildx: the arguments sorted, the target, the platform, and each context in its own folder', async () => {
    const repo = makeRepo({ '.swarmloop/Dockerfile': 'FROM x\n', 'shared/lib.txt': 'lib\n' });
    const legacy = { repoPath: repo, path: 'shared', ref: 'HEAD', repository: 'legacy' };
    const fake = fakeDocker();
    const options: BuildOptions = {
      args: { B: '2', A: '1' },
      target: 'prod',
      platform: 'linux/amd64',
      contexts: { legacy, pkg: 'docker-image://node:22' },
    };
    const tag = await resolveProjectImage(fake.docker, repo, 'demo', own, 'HEAD', options);
    const build = fake.built[0];
    expect(build?.args.slice(0, 6)).toEqual(['buildx', 'build', '--load', '--progress=plain', '-t', tag]);
    const flags = build?.args.slice(build.args.indexOf('--build-arg'), -1) ?? [];
    expect(flags.slice(0, 8)).toEqual([
      '--build-arg',
      'A=1',
      '--build-arg',
      'B=2',
      '--target',
      'prod',
      '--platform',
      'linux/amd64',
    ]);
    expect(flags.slice(8)).toEqual([
      '--build-context',
      expect.stringMatching(/^legacy=/),
      '--build-context',
      'pkg=docker-image://node:22',
    ]);
    expect(build?.contextFiles).toEqual({ legacy: ['lib.txt'] });
    expect(flags[9]?.slice('legacy='.length).startsWith(build?.context ?? '')).toBe(false);
    expect(build?.file.endsWith('.swarmloop/Dockerfile')).toBe(true);
  });

  it('hashes the pinned commit, not the commit under test: a new pin changes the tag, an unrelated commit under test keeps it', async () => {
    const repo = makeRepo({ '.swarmloop/Dockerfile': 'FROM x\n', 'shared/lib.txt': 'lib\n' });
    const first = runGit(repo, ['rev-parse', 'HEAD']).trim();
    const pinned = (ref: string): BuildOptions => ({
      args: { A: '1' },
      target: 'prod',
      platform: 'linux/amd64',
      commit: ref,
      contexts: { legacy: { repoPath: repo, path: 'shared', ref, repository: 'legacy' } },
    });
    const tagOf = (options: BuildOptions | undefined, ref: string) =>
      resolveProjectImage(fakeDocker().docker, repo, 'demo', own, ref, options);
    const base = await tagOf(pinned(first), first);
    const changed: BuildOptions[] = [
      { ...pinned(first), args: { A: '2' } },
      { ...pinned(first), target: 'dev' },
      { ...pinned(first), platform: 'linux/arm64' },
      { ...pinned(first), contexts: { legacy: 'docker-image://node:22' } },
    ];
    for (const options of changed) {
      expect(await tagOf(options, first)).not.toBe(base);
    }
    commitFiles(repo, { 'unrelated.txt': 'x\n' });
    const second = runGit(repo, ['rev-parse', 'HEAD']).trim();
    expect(await tagOf(pinned(second), second)).not.toBe(base);
    expect(await tagOf(pinned(first), second)).toBe(base);
    expect(await tagOf(undefined, first)).toBe(await tagOf(undefined, second));
  });

  it('passes a git address main context on as it is, with the Dockerfile name inside it, and looks up no main folder', async () => {
    const repo = makeRepo();
    const address = `https://example.com/app.git#${'a'.repeat(40)}:services/api`;
    const fake = fakeDocker();
    const tag = await resolveProjectImage(fake.docker, repo, 'demo', own, 'HEAD', { address });
    expect(fake.built[0]?.args).toEqual([
      'buildx',
      'build',
      '--load',
      '--progress=plain',
      '-t',
      tag,
      '-f',
      '.swarmloop/Dockerfile',
      address,
    ]);
  });

  it('says which path is not committed, in which repository, at which commit', async () => {
    const own2 = { ...own, repository: 'api' };
    await expect(resolveProjectImage(fakeDocker().docker, makeRepo(), 'demo', own2)).rejects.toThrow(
      '.swarmloop is not committed in api at HEAD',
    );
    const repo = makeRepo({ '.swarmloop/Dockerfile': 'FROM x\n' });
    const named = { legacy: { repoPath: repo, path: 'legacy', ref: 'HEAD', repository: 'legacy' } };
    await expect(
      resolveProjectImage(fakeDocker().docker, repo, 'demo', own, 'HEAD', { contexts: named }),
    ).rejects.toThrow('legacy is not committed in legacy at HEAD');
    await expect(resolveProjectImage(fakeDocker().docker, makeRepo(), 'demo', own)).rejects.toThrow(
      '.swarmloop is not committed in demo at HEAD',
    );
  });

  it('throws a SourceUnreadable that names the repository, commit and path it could not read', async () => {
    const error: unknown = await resolveProjectImage(fakeDocker().docker, makeRepo(), 'demo', {
      ...own,
      repository: 'api',
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(SourceUnreadable);
    expect(error).toMatchObject({ repository: 'api', ref: 'HEAD', path: '.swarmloop' });
    expect((error as Error).message).toBe('.swarmloop is not committed in api at HEAD');
  });

  it('keeps the reason git gives when a checkout cannot be read, and says not committed only for a path git does not have', async () => {
    const failure = await resolveProjectImage(fakeDocker().docker, '/nonexistent/checkout', 'demo', own).catch(
      (error: unknown) => error,
    );
    expect((failure as Error).message).toMatch(/^\.swarmloop could not be read in demo at HEAD: fatal: /);
  });
});

describe('a failing build', () => {
  it('rejects with ImageBuildFailed and the build error', async () => {
    const repo = makeRepo({ '.swarmloop/Dockerfile': 'FROM node:22\n' });
    const failing: DockerRunner = (args) =>
      args[0] === 'buildx' ? Promise.reject(new Error('step 2 failed')) : Promise.reject(new Error('No such image'));
    const failure = await resolveProjectImage(failing, repo, 'demo', own).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ImageBuildFailed);
    expect((failure as Error).message).toBe('image build from .swarmloop/Dockerfile failed: step 2 failed');
    expect((failure as ImageBuildFailed).file).toBe('.swarmloop/Dockerfile');
    expect((failure as ImageBuildFailed).content).toMatch(/^[0-9a-f]{12}$/);
  });

  it('puts the tail that keep returns in the message, and hands keep the whole build output', async () => {
    const repo = makeRepo({ '.swarmloop/Dockerfile': 'FROM node:22\n' });
    const whole = Array.from({ length: 500 }, (_, i) => `step line ${i}`).join('\n');
    const failing: DockerRunner = (args) =>
      args[0] === 'buildx' ? Promise.reject(new Error(whole)) : Promise.reject(new Error('No such image'));
    const keep: TailKeeper = (_what, text) => Promise.resolve(`kept ${text.split('\n').length} lines`);
    const failure = await buildImage(failing, repo, 'demo', own, 'HEAD', keep).catch((error: unknown) => error);
    expect((failure as Error).message).toBe('image build from .swarmloop/Dockerfile failed: kept 500 lines');
  });
});

describe('imagePath', () => {
  it('reads PATH from the image and falls back to the usual one', async () => {
    const docker: DockerRunner = () => Promise.resolve('["PATH=/usr/local/bin:/usr/bin:/bin","NODE_VERSION=22"]\n');
    expect(await imagePath(docker, 'node:22')).toBe('/usr/local/bin:/usr/bin:/bin');
    const broken: DockerRunner = () => Promise.reject(new Error('x'));
    expect(await imagePath(broken, 'x')).toBe(DEFAULT_PATH);
    const odd: DockerRunner = () => Promise.resolve('["PATH=/a b;rm"]');
    expect(await imagePath(odd, 'x')).toBe(DEFAULT_PATH);
  });
});

/**
 * A docker that answers `image inspect` with "no such image", and hangs the `verb` call until its own signal aborts, then
 * rejects with the signal's reason, as defaultDocker does. `reached` resolves when the hung call starts.
 */
function hangingDocker(verb: string) {
  const calls: string[][] = [];
  let arrived: () => void = () => undefined;
  const reached = new Promise<void>((resolve) => {
    arrived = () => resolve();
  });
  const docker: DockerRunner = (args, _timeoutMs, signal) => {
    calls.push(args);
    if (args[0] !== verb) {
      return Promise.reject(new Error('No such image'));
    }
    arrived();
    return new Promise<string>((_resolve, reject) => {
      signal?.addEventListener('abort', () => reject(haltReason(signal)), { once: true });
    });
  };
  return { docker, calls, reached };
}

describe('a halt during the image work', () => {
  beforeEach(() => jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] }));
  afterEach(() => jest.useRealTimers());

  it('ends a halt during the pull with the halt reason within ten seconds, and starts no build', async () => {
    const { docker, calls, reached } = hangingDocker('pull');
    const controller = new AbortController();
    const reason = new StepStopped();
    const config = { source: 'x', image: 'node:22', cache: [], checks: [] };
    const pending = buildImage(docker, makeRepo(), 'demo', config, 'HEAD', keepWhole, undefined, controller.signal);
    await reached;
    expect(await settleAfterHalt(controller, reason, pending)).toEqual({ value: reason });
    expect(calls.some((call) => call[0] === 'buildx')).toBe(false);
  });

  it('ends a halt during the build within ten seconds with the halt reason, not a failed build, and removes the export', async () => {
    const repo = makeRepo({ '.swarmloop/Dockerfile': 'FROM node:22\n' });
    const { docker, calls, reached } = hangingDocker('buildx');
    const controller = new AbortController();
    const reason = new StepStopped();
    const pending = buildImage(docker, repo, 'demo', own, 'HEAD', keepWhole, undefined, controller.signal);
    await reached;
    const build = calls.find((call) => call[0] === 'buildx') ?? [];
    const file = valueAfter(build, '-f');
    expect(existsSync(file)).toBe(true);
    expect(await settleAfterHalt(controller, reason, pending)).toEqual({ value: reason });
    expect(existsSync(file)).toBe(false);
  });

  it('stops at once when the signal is already aborted: no build starts', async () => {
    const controller = new AbortController();
    const reason = new StepStopped();
    controller.abort(reason);
    const fake = fakeDocker();
    const repo = makeRepo({ '.swarmloop/Dockerfile': 'FROM node:22\n' });
    await expect(
      buildImage(fake.docker, repo, 'demo', own, 'HEAD', keepWhole, undefined, controller.signal),
    ).rejects.toBe(reason);
    expect(fake.count('buildx')).toBe(0);
  });

  it('stops after the tag check when the halt comes then: no export, no build, and no temp folder left', async () => {
    const repo = makeRepo({ '.swarmloop/Dockerfile': 'FROM node:22\n' });
    const controller = new AbortController();
    const reason = new StepStopped();
    const fake = fakeDocker();
    const docker: DockerRunner = (args, timeoutMs, signal) => {
      if (args[0] === 'image') setImmediate(() => controller.abort(reason));
      return fake.docker(args, timeoutMs, signal);
    };
    const tmp = mkdtempSync(join(tmpdir(), 'swarmloop-halt-export-'));
    const saved = process.env.TMPDIR;
    process.env.TMPDIR = tmp;
    try {
      await expect(buildImage(docker, repo, 'demo', own, 'HEAD', keepWhole, undefined, controller.signal)).rejects.toBe(
        reason,
      );
      expect(fake.count('buildx')).toBe(0);
      expect(readdirSync(tmp)).toEqual([]);
    } finally {
      if (saved === undefined) {
        delete process.env.TMPDIR;
      } else {
        process.env.TMPDIR = saved;
      }
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('resolveProjectImage in a checkout the server user does not own', () => {
  let root: string;
  let saved: string | undefined;

  beforeEach(() => {
    saved = process.env.SWARMLOOP_ROOT;
    root = realpathSync(mkdtempSync(join(tmpdir(), 'swarmloop-root-')));
    process.env.SWARMLOOP_ROOT = root;
  });

  afterEach(() => {
    clearGitFaults();
    if (saved === undefined) {
      delete process.env.SWARMLOOP_ROOT;
    } else {
      process.env.SWARMLOOP_ROOT = saved;
    }
    rmSync(root, { recursive: true, force: true });
  });

  it('builds the image from a worktree under the roots', async () => {
    const source = makeRepo({ '.swarmloop/Dockerfile': 'FROM node:22\n' });
    const tree = join(root, 'worktrees', 'PROJ-1', 'app');
    mkdirSync(join(root, 'worktrees', 'PROJ-1'), { recursive: true });
    runGit(source, ['worktree', 'add', '--detach', tree]);
    distrustGit(join(root, 'worktrees'));
    const fake = fakeDocker();

    await resolveProjectImage(fake.docker, tree, 'demo', own);

    expect(fake.count('buildx')).toBe(1);
  });
});
