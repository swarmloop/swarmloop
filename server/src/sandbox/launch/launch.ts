import { chmodSync, chownSync, existsSync, mkdirSync, readdirSync, realpathSync, statSync, writeFileSync } from 'fs';
import { homedir } from 'os';
import { dirname, join, resolve } from 'path';
import type { RuntimeName } from '../../integrations/agent-runtime/agent-runtime.registry';
import { runtimeFor } from '../../integrations/agent-runtime/agent-runtime.registry';
import { SwarmloopError } from '../../core/errors/swarmloop-error';
import { runStateFolder } from '../../core/files/run-folder';
import { assertLaunchAllowed, envArgs } from './guard';
import { readDefaultSettings } from '../../config/env/load-env';
import { rawEnv } from '../../config/env/process-env';
import { sandboxNetworkName } from './hosts';
import { imageName } from '../images/image-resolver';
import { assertTmp, sandboxMount } from './checks';
import { CLI_ROOT, egressProxyArgs, projectImageArgs, servicesVolumeArgs } from './args';
import { coreListText } from '../limits/core-slices';
import type { SandboxLaunch } from './types';

import type { SandboxMount } from '../../core/files/sandbox-mount';
export type { ManifestHosts, ProjectLaunch, SandboxLaunch } from './types';
export { CLI_ROOT } from './args';
/** Test runners and JVM builds start many threads, and every thread counts. Still a ceiling against a fork bomb. */
export const PROJECT_PIDS = '1024';
/**
 * Agents run their commands in a login shell (`bash -lc`), and /etc/profile of Debian and Ubuntu images sets PATH
 * anew, which drops the CLI directory and its `rg`. The home profile runs after it and puts the sandbox PATH back.
 */
export const KEEP_PATH = `printf 'export PATH="%s"\\n' "$PATH" > "$HOME/.profile" && cp "$HOME/.profile" "$HOME/.bash_profile" && exec "$@"`;

const SANDBOX_PIDS = '256';

/** Below the default weight of 1024 that the server and the dashboard keep, so they win a fight for the CPU. */
export const SANDBOX_CPU_SHARES = 256;

/** A check gets four times the weight of an agent, so on cores they share the check gets four times the CPU time. */
export const CHECK_CPU_SHARES = 1024;

export function modelApiHosts(runtime: RuntimeName): string[] {
  return [...runtimeFor(runtime).apiHosts];
}

/** The agent image of a runtime. */
export function agentImage(runtime: RuntimeName): string {
  return imageName(runtimeFor(runtime).component);
}

/** Containers for one step, including fan-out names such as code-review-security. */
export function stepContainers(base: string, names: readonly string[]): string[] {
  return names.filter((name) => name === base || name.startsWith(`${base}-`));
}

/** The labels every run container carries, so a Stop finds it without guessing from its name. */
export function runLabels(launch: Pick<SandboxLaunch, 'runKey' | 'step' | 'attemptId'>): string[] {
  return [
    '--label',
    `swarmloop.run=${launch.runKey}`,
    '--label',
    `swarmloop.step=${launch.step}`,
    '--label',
    `swarmloop.attempt=${launch.attemptId}`,
  ];
}

export function containerName(runKey: string, step: string): string {
  const name = `swarmloop-${runKey}-${step}`.toLowerCase();
  if (!/^[a-z0-9][a-z0-9_.-]+$/.test(name)) {
    throw new SwarmloopError('sandbox container name is invalid');
  }
  return name;
}

export function mountsForRun(worktreesDir: string, targetPath: string | null): SandboxMount[] {
  if (targetPath) {
    return [{ hostPath: targetPath, containerPath: '/work' }];
  }
  const names = readdirSync(worktreesDir)
    .filter((name) => !name.startsWith('.') && statSync(join(worktreesDir, name)).isDirectory())
    .sort();
  if (names.length === 0) {
    return [{ hostPath: worktreesDir, containerPath: '/work' }];
  }
  return names.map((name) => ({ hostPath: join(worktreesDir, name), containerPath: `/work/${name}` }));
}

export interface BindMount {
  destination: string;
  source: string;
}

/** Path the Docker daemon can bind. The server may see the same directory through a different mount. */
export function resolveDaemonPath(containerPath: string, binds: BindMount[]): string {
  const real = realPathOf(containerPath);
  const hit = binds
    .filter((bind) => covers(bind.destination, real))
    .sort((left, right) => right.destination.length - left.destination.length)[0];
  if (!hit) {
    return real;
  }
  return `${hit.source}${real.slice(hit.destination.length)}`;
}

export function realPathOf(path: string): string {
  return existsSync(path) ? realpathSync(path) : resolve(path);
}

export function covers(destination: string, real: string): boolean {
  return destination !== '/' && (real === destination || real.startsWith(`${destination}/`));
}

const STATE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** A run key or a step name that is safe to use as one folder name. */
export function isStateName(name: string): boolean {
  return STATE_NAME.test(name);
}

export function agentStateDir(root: string, key: string, step?: string): string {
  if (!isStateName(key)) {
    throw new SwarmloopError('sandbox container name is invalid');
  }
  const base = runStateFolder(root, key);
  if (!step) {
    return base;
  }
  if (!isStateName(step)) {
    throw new SwarmloopError('sandbox step is invalid');
  }
  return join(base, step);
}

/** The sandbox user must be able to write the session directory. */
export function prepareStateDir(path: string, userId: number): void {
  mkdirSync(path, { recursive: true });
  try {
    chownSync(path, userId, userId);
    chmodSync(path, 0o700);
  } catch {
    chmodSync(path, 0o777);
  }
}

/** Writes files into a state directory so the sandbox user can read them. Paths are relative to it. */
export function writeHomeFiles(
  files: readonly { path: string; content: string; mode: number }[],
  statePath: string,
  userId: number,
): void {
  for (const file of files) {
    const path = join(statePath, file.path);
    prepareStateDir(dirname(path), userId);
    writeFileSync(path, file.content);
    chmodSync(path, file.mode);
  }
}

export function sandboxUserId(
  own = typeof process.getuid === 'function' ? (process.getuid() ?? 0) : 0,
  configured = rawEnv().SWARMLOOP_UID,
): number {
  if (own > 0) {
    return own;
  }
  const parsed = Number(configured);
  if (Number.isInteger(parsed) && parsed > 0) {
    return parsed;
  }
  return Number(readDefaultSettings().SWARMLOOP_UID);
}

/** A Docker runtime such as `runsc` (gVisor), which gives each sandbox its own kernel. Empty is Docker's default. */
export function sandboxEngine(value = rawEnv().SANDBOX_DOCKER_RUNTIME): string {
  const engine = (value ?? '').trim();
  if (engine !== '' && !/^[a-z][a-z0-9_.-]{0,63}$/.test(engine)) {
    throw new SwarmloopError('SANDBOX_DOCKER_RUNTIME is not a runtime name');
  }
  return engine;
}

/** The cores a project container may use. Tools size themselves to the cores they see. */
function coreArgs(launch: SandboxLaunch): string[] {
  return launch.project && launch.cpuSlice ? ['--cpuset-cpus', coreListText(launch.cpuSlice)] : [];
}

/** The CPU weight: a check on cores of its place outweighs agents and setup. */
function cpuShares(launch: SandboxLaunch): number {
  return launch.project && launch.cpuSlice && launch.checkPlace !== undefined ? CHECK_CPU_SHARES : SANDBOX_CPU_SHARES;
}

/**
 * A container that runs project commands gets its run folder from the disk as /tmp, so a large suite does not
 * run out of memory-backed space. Every other container keeps a small tmpfs.
 */
function tmpArgs(launch: SandboxLaunch, home: string): string[] {
  if (!launch.project) {
    if (launch.tmp) {
      throw new SwarmloopError('sandbox /tmp is not allowed');
    }
    return ['--tmpfs', '/tmp:rw,nosuid,nodev,size=64m,mode=1777'];
  }
  if (!launch.tmp) {
    throw new SwarmloopError('sandbox /tmp is missing');
  }
  assertTmp(launch.tmp, home, launch.workRoots);
  return ['--mount', sandboxMount(launch.tmp)];
}

/** The `--mount` or `--tmpfs` arg that gives the container its home. */
function homeArgs(launch: SandboxLaunch, state: SandboxMount | undefined): string[] {
  if (state) {
    return ['--mount', sandboxMount(state)];
  }
  return ['--tmpfs', `/home/sandbox:rw,nosuid,nodev,size=64m,uid=${launch.userId},gid=${launch.userId},mode=700`];
}

/** The args from the working directory on: the image and what it runs. */
function commandArgs(launch: SandboxLaunch): string[] {
  const project = launch.project;
  const workdir = launch.mounts[0]?.containerPath ?? '/work';
  if (project?.shell !== undefined) {
    return ['--workdir', workdir, '--entrypoint', 'sh', project.image, '-c', project.shell];
  }
  if (project) {
    const [command, ...rest] = launch.command;
    return [
      '--workdir',
      workdir,
      '--entrypoint',
      'sh',
      project.image,
      '-c',
      KEEP_PATH,
      'sh',
      `${CLI_ROOT}/bin/${command ?? ''}`,
      ...rest,
    ];
  }
  return ['--workdir', workdir, agentImage(launch.runtime), ...launch.command];
}

export function sandboxArgs(launch: SandboxLaunch, home = homedir(), engine = sandboxEngine()): string[] {
  assertLaunchAllowed(launch, home);
  const state =
    launch.stateMount ??
    (launch.statePath ? { hostPath: launch.statePath, containerPath: '/home/sandbox', readonly: false } : undefined);
  const network = sandboxNetworkName(launch.allowHosts);
  const args = ['run', '--rm'];
  const runtime = sandboxEngine(engine);
  if (runtime !== '') {
    args.push('--runtime', runtime);
  }
  if (launch.stdin) {
    args.push('-i');
  }
  args.push(
    '--name',
    containerName(launch.runKey, launch.step),
    ...runLabels(launch),
    ...(launch.resultLost ? ['--label', 'swarmloop.result=lost'] : []),
    '--user',
    `${launch.userId}:${launch.userId}`,
    '--cap-drop',
    'ALL',
    '--security-opt',
    'no-new-privileges',
    '--pids-limit',
    launch.project ? PROJECT_PIDS : SANDBOX_PIDS,
    '--cpu-shares',
    String(cpuShares(launch)),
    ...coreArgs(launch),
    '--read-only',
    ...tmpArgs(launch, home),
  );
  if (launch.memoryCapBytes !== undefined) {
    args.push('--memory', `${launch.memoryCapBytes}b`);
  }
  args.push(...homeArgs(launch, state));
  projectImageArgs(args, launch);
  egressProxyArgs(args, launch, network);
  args.push(...envArgs(launch));
  for (const mount of launch.mounts) {
    args.push('--mount', sandboxMount(mount));
  }
  args.push(...servicesVolumeArgs(launch));
  args.push(...commandArgs(launch));
  return args;
}
