import { spawn, ChildProcess } from 'child_process';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'path';
import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy, Optional } from '@nestjs/common';
import { AppConfig, splitList } from '../config/env/env';
import { rawEnv } from '../config/env/process-env';
import { resolveRepoRoot } from '../config/env/repo-root';
import { Clock, SystemClock } from '../core/clock';
import { RuntimeName } from '../integrations/agent-runtime/agent-runtime.registry';
import { barrier } from '../core/runtime/barrier';
import { ERROR_CODES } from '../contract/reasons/error-codes';
import { SwarmloopError } from '../core/errors/swarmloop-error';
import type { SandboxMount } from '../core/files/sandbox-mount';
import { agentImage, prepareStateDir, SandboxLaunch, sandboxArgs, sandboxUserId } from './launch/launch';
import { hostName, isLocalHost, sandboxNetworkName } from './launch/hosts';
import { attemptRunning, killAttempt, stopRun } from './containers/run-containers';
import type { DockerRunner } from './containers/run-containers';
import { workRootsAt } from './mounts/allowed-path';
import { emptyWorkPath } from './mounts/empty-work-mount';
import { Egress, egressMode } from './containers/egress';
import { imageMissing } from './images/image-resolver';
import { withEgress } from './containers/proxy/egress-launch';
import { gitMetadataDir, projectGitMounts } from './mounts/project-git';
import { defaultDocker } from './containers/default-docker';
import type { DockerMachine } from './containers/docker-machine';
import { RunningWork } from './containers/running-work';
import { ContainerStats } from './containers/container-stats';
import { MachineLimits } from './limits/machine-limits';
import { ContainerGate, lineHold } from './containers/container-gate';
import { WorkRoom } from './limits/work-room';
import type { WorkNeed } from './limits/work-room';
import { MetadataRemoval } from './mounts/metadata-removal';
import { OwnMounts } from './mounts/own-mounts';
import type { DaemonPlace } from './mounts/own-mounts';
import { handToSandbox, SandboxOwnership } from './launch/owner';
import type { AgentHold } from './containers/container-gate';

export type { DockerRunner };

/**
 * Kills a docker child when its signal aborts and ends it with the signal's reason. An aborted signal does so in a
 * microtask, so the caller's listeners are attached first. The abort listener goes when the child closes.
 */
function endOnHalt(child: ChildProcess, signal: AbortSignal): void {
  const onAbort = (): void => {
    child.kill();
    child.emit('error', signal.reason);
  };
  if (signal.aborted) queueMicrotask(onAbort);
  else signal.addEventListener('abort', onAbort, { once: true });
  child.once('close', () => signal.removeEventListener('abort', onAbort));
}

/** What a held spawn carries: the pause, its hold in the gate's line, and the start and need its container is counted under. */
interface SpawnHold {
  onPaused: () => void;
  agent?: AgentHold;
  work?: 'check' | 'setup';
  need?: WorkNeed;
  onWait?: (text: string) => void;
  start?: string;
}

export interface SandboxChild extends ChildProcess {
  containerName: string;
  /** The memory cap the container started with. Unset for a container that did not go through `spawn`. */
  memoryCapBytes?: number;
}

@Injectable()
export class SandboxService implements OnApplicationBootstrap, OnModuleDestroy {
  private docker: DockerRunner = defaultDocker;
  private readonly ownMounts = new OwnMounts(() => this.docker);
  private ownership = new SandboxOwnership();
  private egressProxy: Egress | null = null;
  private readonly limits: MachineLimits;

  readonly gate: ContainerGate;
  readonly work: RunningWork;
  readonly room: WorkRoom;
  private readonly metadataRemoval = new MetadataRemoval();
  private readonly containerStats: ContainerStats;
  private rendererName: string | undefined;

  constructor(
    @Optional() private readonly config?: AppConfig,
    @Optional() gate?: ContainerGate,
    @Optional() work?: RunningWork,
    @Optional() clock?: Clock,
    @Optional() room?: WorkRoom,
  ) {
    this.work = work ?? new RunningWork();
    this.room = room ?? new WorkRoom(this.work);
    this.gate = gate ?? new ContainerGate(config, this.room);
    const time = clock ?? new SystemClock();
    this.limits = new MachineLimits(() => this.docker, config, time);
    this.room.useSize(() => this.limits.knownRoom());
    this.containerStats = new ContainerStats((args) => this.docker(args), this.work, time);
  }

  /**
   * Sets the renderer's cores from what the checks hold now, so a pin a crash left never stays: nothing is held at start.
   * The API does not wait for docker: the write is owned work that the close waits for, and it is tried again once docker answers.
   */
  onApplicationBootstrap(): void {
    void this.limits.pinRenderer();
  }

  async onModuleDestroy(): Promise<void> {
    await this.metadataRemoval.drained();
    await this.limits.close();
  }

  useDocker(docker: DockerRunner): void {
    this.docker = docker;
    this.egressProxy = null;
    this.limits.forget();
  }

  /** Replaces the hand-over of a mounted tree to the sandbox user. */
  useHandOver(handOver: typeof handToSandbox): void {
    this.ownership = new SandboxOwnership(handOver);
  }

  /** Prepares writable volume subpaths once per Git index and user, shared by the server's containers. */
  prepareMounts(mounts: SandboxMount[], uid: number): Promise<number> {
    return this.ownership.prepare(mounts, uid);
  }

  /** Docker's CPUs and memory. Only an answer is kept, so an outage is tried again. */
  machine(): Promise<DockerMachine | undefined> {
    return this.limits.machine();
  }

  /** The kept answer of `machine()`; no docker call. */
  knownMachine(): DockerMachine | undefined {
    return this.limits.knownMachine();
  }

  /** The memory cap every container gets: Docker's memory less the reserve. */
  memoryCap(): Promise<number | undefined> {
    return this.limits.containerCap();
  }

  /** Keeps cores from the agent and setup containers that start after this call and runs the renderer on them, until the returned function gives them back. */
  holdCores(cores: number[]): Promise<() => Promise<void>> {
    return this.limits.holdCores(cores);
  }

  /**
   * The name of the renderer container that `stats` reads, or undefined outside compose. The first time a name is
   * found, the renderer is counted in the running work: it never waits, and its last sample takes room from the starts.
   */
  async rendererContainer(): Promise<string | undefined> {
    const name = await this.limits.rendererContainer();
    if (name && name !== this.rendererName) {
      if (this.rendererName) {
        this.work.end(this.rendererName);
      }
      this.rendererName = name;
      this.work.start(name, 'renderer');
    }
    return name;
  }

  /** The egress proxy all sandboxes go out through. SANDBOX_EGRESS=open turns it off. */
  egress(): Egress | null {
    if (egressMode(rawEnv().SANDBOX_EGRESS) === 'open') {
      return null;
    }
    const root = resolveRepoRoot(rawEnv().SWARMLOOP_ROOT, __dirname);
    const clock = new SystemClock();
    this.egressProxy ??= new Egress({
      docker: (args, timeoutMs) => this.docker(args, timeoutMs),
      policyDir: join(root, 'data', 'egress'),
      resolveMount: async (mount) => (await this.withDaemonPaths([mount]))[0] ?? mount,
      now: () => clock.now(),
      uid: sandboxUserId(),
      own: process.getuid?.() ?? 0,
    });
    return this.egressProxy;
  }

  /** Docker answers and the agent image is on the host. Either failure blocks the run instead of costing an attempt. */
  async assertReady(runtime: RuntimeName): Promise<void> {
    try {
      await this.docker(['info']);
    } catch {
      throw new SwarmloopError('docker is not running', {
        code: ERROR_CODES.DOCKER_UNAVAILABLE,
        category: 'environment',
      });
    }
    const image = agentImage(runtime);
    try {
      await this.docker(['image', 'inspect', image]);
    } catch {
      throw imageMissing(image);
    }
  }

  /**
   * With `held`, the container waits while the server is paused (`onPaused` says so once) and is counted until it ends,
   * under the start `held.start` names, linked to its `need`.
   * With `held.agent` or `held.work` 'setup', it also waits in the gate's line until the room fits its need, and an
   * agent while AGENTS_PARALLEL agent containers run, unless `held.agent.withoutPlace` says the start takes no place,
   * as a planner's does. A check is not asked by the gate: its own line asks the room and passes its start and need.
   * Without `held`, the container starts at once and is not counted.
   */
  async spawn(given: Omit<SandboxLaunch, 'workRoots' | 'emptyWork'>, held?: SpawnHold): Promise<SandboxChild> {
    const egress = this.egress();
    const start = held?.start ?? held?.agent?.start ?? randomUUID();
    const admitted = held
      ? await this.gate.admit(held.onPaused, given.runKey, lineHold({ ...held, start }))
      : () => undefined;
    let metadata: SandboxMount[] = [];
    let owned: string[] = [];
    let release = () => undefined as void;
    let started = '';
    const cleanup = () => {
      this.work.end(started);
      admitted();
      release();
      this.metadataRemoval.remove(owned);
    };
    try {
      const memoryCapBytes = await this.limits.containerCap();
      if (given.project && given.statePath) {
        prepareStateDir(given.statePath, given.userId);
        ({ mounts: metadata, owned } = await projectGitMounts(given.mounts, gitMetadataDir(dirname(given.statePath))));
      }
      const cpuSlice = given.cpuSlice !== undefined ? (given.cpuSlice ?? undefined) : this.limits.coreSlice(given);
      const prepared = { ...given, mounts: [...given.mounts, ...metadata], memoryCapBytes, cpuSlice };
      const acquired = egress ? await withEgress(egress, prepared) : { launch: prepared, release: () => undefined };
      release = acquired.release;
      const { launch } = acquired;
      const child = await this.spawnLaunch(launch);
      child.memoryCapBytes = memoryCapBytes;
      started = this.count(child.containerName, start, held);
      child.once('close', cleanup);
      child.once('error', cleanup);
      return child;
    } catch (error) {
      cleanup();
      throw error;
    }
  }

  /** Counts a started container in the running work under its start, linked to its need. Returns its name, or '' for a container that is not counted. */
  private count(name: string, start: string, held: SpawnHold | undefined): string {
    const kind = held?.agent ? 'agent' : held?.work;
    if (!kind) {
      return '';
    }
    this.work.start(name, kind, { start, need: held?.need ?? held?.agent?.need });
    return name;
  }

  private async spawnLaunch(launch: Omit<SandboxLaunch, 'workRoots' | 'emptyWork'>): Promise<SandboxChild> {
    const mounts = await this.withDaemonPaths(launch.mounts);
    const tmp = launch.tmp ? (await this.withDaemonPaths([launch.tmp]))[0] : undefined;
    await this.prepareMounts(mounts, launch.userId);
    if (launch.statePath) {
      prepareStateDir(launch.statePath, launch.userId);
    }
    const [stateMount] = launch.statePath
      ? await this.withDaemonPaths([{ hostPath: launch.statePath, containerPath: '/home/sandbox', readonly: false }])
      : [];
    const env = rawEnv();
    const root = resolveRepoRoot(env.SWARMLOOP_ROOT, __dirname);
    const workRoots = workRootsAt(root, env.CHECKOUTS_ROOT, splitList(env.SWARMLOOP_REPOS));
    const full: SandboxLaunch = {
      ...launch,
      mounts,
      ...(tmp ? { tmp } : {}),
      workRoots,
      emptyWork: emptyWorkPath(root),
      ...(stateMount ? { stateMount } : {}),
    };
    const args = sandboxArgs(full);
    const network = full.egress ? null : sandboxNetworkName(full.allowHosts);
    if (network) {
      await this.ensureNetwork(
        network,
        full.allowHosts.every((entry) => isLocalHost(hostName(entry))),
      );
    }
    const name = args[args.indexOf('--name') + 1] ?? '';
    await this.remove(name);
    const child = this.spawnDocker(args);
    await barrier('after-container-create');
    return child;
  }

  /** Runs one docker command through the same runner as the other calls. */
  run(args: string[], timeoutMs?: number, signal?: AbortSignal): Promise<string> {
    return this.docker(args, timeoutMs, signal);
  }

  /**
   * Starts a docker command that streams its output. The caller builds and checks the args.
   * Stdin is a pipe for a launch with `-i` before `--name`, and for a command the caller asks it for (`docker cp -`).
   * With a signal, an abort kills the child and ends it with the signal's reason.
   */
  spawnDocker(args: string[], options: { stdin?: boolean; signal?: AbortSignal } = {}): SandboxChild {
    const interactive = options.stdin === true || args.slice(0, args.indexOf('--name')).includes('-i');
    const stdin = interactive ? 'pipe' : 'ignore';
    const child = spawn('docker', args, { stdio: [stdin, 'pipe', 'pipe'] }) as SandboxChild;
    child.containerName = args[args.indexOf('--name') + 1] ?? '';
    if (options.signal) endOnHalt(child, options.signal);
    return child;
  }

  async stats(name: string): Promise<{ cpuPercent: number; rssBytes: number }> {
    return this.containerStats.sample(name);
  }

  async kill(name: string): Promise<void> {
    try {
      await this.docker(['kill', name]);
    } catch {
      return;
    }
  }

  /**
   * Takes the run's containers out of a pause's wait, then stops every container of it: graceful first, then a kill, then a second listing to confirm.
   * 'unknown' when docker did not answer or a container is still listed.
   */
  stopRun(runKey: string, step: string, graceSeconds: number): Promise<'gone' | 'unknown'> {
    this.gate.drop(runKey);
    return stopRun(this.docker, runKey, step, graceSeconds);
  }

  /** True when docker answers. Read-only: nothing starts, and a failure is false, never a throw. */
  async dockerAnswers(): Promise<boolean> {
    try {
      await this.docker(['info']);
      return true;
    } catch {
      return false;
    }
  }

  /** True while a container of the attempt runs, false when none does, null when docker did not answer. */
  attemptRunning(attemptId: string): Promise<boolean | null> {
    return attemptRunning(this.docker, attemptId);
  }

  /** Kills and removes the containers of an attempt. False when docker did not answer or one is still listed. */
  killAttempt(attemptId: string): Promise<boolean> {
    return killAttempt(this.docker, attemptId);
  }

  /**
   * Removes dangling images and build cache older than 24 hours. Tagged images, volumes and containers stay.
   * A docker that fails is logged: housekeeping never stops a run.
   */
  async pruneDocker(): Promise<void> {
    for (const args of [
      ['image', 'prune', '-f'],
      ['builder', 'prune', '-f', '--filter', 'until=24h'],
    ]) {
      try {
        await this.docker(args, 300_000);
      } catch (error) {
        new Logger(SandboxService.name).warn(
          `docker ${args[0]} prune failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }

  /** What docker takes on the disk, as `docker system df` prints it. */
  async dockerUsage(): Promise<string> {
    try {
      return (await this.docker(['system', 'df'])).trim();
    } catch {
      return 'unavailable';
    }
  }

  async remove(name: string): Promise<void> {
    try {
      await this.docker(['rm', '-f', '-v', name]);
    } catch {
      return;
    }
  }

  withDaemonPaths(mounts: SandboxMount[]): Promise<SandboxMount[]> {
    return this.ownMounts.withDaemonPaths(mounts);
  }

  /** Where the daemon finds a server folder: a volume with a subpath, or a path. */
  daemonPlace(dir: string): Promise<DaemonPlace> {
    return this.ownMounts.daemonPlace(dir);
  }

  async ensureNetwork(name: string, internal: boolean): Promise<void> {
    try {
      await this.docker(['network', 'inspect', name]);
    } catch {
      const args = ['network', 'create'];
      if (internal) {
        args.push('--internal');
      }
      args.push(name);
      await this.docker(args);
    }
  }
}
