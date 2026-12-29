import { basename } from 'path';
import type { AppConfig, SwarmloopEnv } from '../../config/env/env';
import { storedProjects } from '../../config/agents/checkout-path';
import { resolveRepoRoot } from '../../config/env/repo-root';
import type { Clock } from '../../core/clock';
import { ERROR_CODES } from '../../contract/reasons/error-codes';
import { SwarmloopError } from '../../core/errors/swarmloop-error';
import type { SandboxMount } from '../../core/files/sandbox-mount';
import { keptTail, runLogPath, type TailKeeper } from '../../core/output/run-logs';
import type { CheckoutRepository } from '../../history/accounts/checkout.repository';
import type { CheckCommandRepository } from '../../history/commands/check-command.repository';
import type { DocumentRepository } from '../../history/documents/document.repository';
import type { RunEntity } from '../../history/entities';
import { root } from '../../history/files/run-paths';
import type { KeptNeedsRepository } from '../../history/stats/kept-needs.repository';
import type { RuntimeName } from '../../integrations/agent-runtime/agent-runtime';
import type { LiveHub } from '../../live/live.hub';
import type { CheckNetworks } from '../../sandbox/containers/check-network';
import type { ProjectLaunch } from '../../sandbox/launch/launch';
import { agentImage } from '../../sandbox/launch/launch';
import type { SandboxService } from '../../sandbox/sandbox.service';
import type { BrowserRunner } from '../checks/browser/check-run';
import { checksDefinition, type ImageSource } from '../checks/definition';
import { ENVIRONMENT, readRecord } from '../checks/repo-pass';
import { ENVIRONMENT_BUILD, type EnvironmentBuildFailure } from '../../contract/states/environment-build';
import { ImageBuildFailed, imagePath, resolveProjectImage } from '../image/project-image';
import { isEnvironmentFile, originHosts, readEnvironmentConfig } from './config';
import type { ProjectServices } from '../services/with-services';
import { ProjectLaunches } from './launches';
import { runShell, setupWorkKey, type ShellDeps } from './run-shell';
import type { AgentEnvironment, EnvironmentInput, EnvironmentRecord, PreparedEnvironment } from './types';

/** The mount of the repository the environment is read from: the one named for it, else the first. */
export function environmentMount(mounts: SandboxMount[], repo: string): SandboxMount | undefined {
  return mounts.find((item) => basename(item.hostPath) === repo) ?? mounts[0];
}

export interface EnvironmentDeps {
  /** Where the folder a check keeps goes: into the run. */
  config: AppConfig;
  env: () => Pick<SwarmloopEnv, 'SWARMLOOP_ROOT' | 'CHECKS_PARALLEL' | 'SWARMLOOP_BUILD_REVISION'>;
  clock: Clock;
  sandbox: Pick<
    SandboxService,
    | 'run'
    | 'spawn'
    | 'kill'
    | 'remove'
    | 'withDaemonPaths'
    | 'stats'
    | 'machine'
    | 'holdCores'
    | 'rendererContainer'
    | 'room'
  >;
  documents: Pick<DocumentRepository, 'latestBody' | 'putDocument' | 'documentsOfKinds'>;
  commands: Pick<CheckCommandRepository, 'add' | 'save'>;
  checkouts: Pick<CheckoutRepository, 'originOf'>;
  live?: Pick<LiveHub, 'log' | 'changed'>;
  halted?: (key: string) => boolean;
  /** The halt signal of a run, which ends the run's image, probe, setup and check waits. */
  signal?: (key: string) => AbortSignal;
  /** Runs a browser check with its browser and app. */
  browser?: BrowserRunner;
  /** Starts a project's services beside a check, a capture or the agent. */
  services?: Pick<ProjectServices, 'withServices'>;
  /** The check network a check with services runs on. */
  networks?: Pick<CheckNetworks, 'withNetwork'>;
  /** The kept needs of the setups, which wait for the room in the gate's line. */
  keptNeeds?: Pick<KeptNeedsRepository, 'load' | 'need'>;
}

/** The setup of a project's environment ended with an exit code that is not 0. */
export class SetupFailed extends SwarmloopError {
  constructor(repo: string, exitCode: number, tail: string) {
    super(`${repo} environment setup failed (exit ${exitCode}):\n${tail}`);
    this.name = 'SetupFailed';
  }
}

/** The run's repository has an environment that does not build on its base, and the run's plan does not change it: the run waits for main's environment. */
export class EnvironmentDoesNotBuild extends SwarmloopError {
  constructor(repo: string, file: string) {
    super(`waits for the environment of ${repo} to build: ${file} does not build on its base`);
    this.name = 'EnvironmentDoesNotBuild';
  }
}

/** The project image of a run's environment, the CLI mounted into it and the setup that runs once for the run. */
export class ProjectPreparation {
  private readonly launches: ProjectLaunches;
  /** The docker commands of the image builds, through the sandbox. */
  private readonly docker = (args: string[], timeoutMs?: number, signal?: AbortSignal) =>
    this.sandbox.run(args, timeoutMs, signal);
  protected readonly clock: Clock;
  protected readonly sandbox: EnvironmentDeps['sandbox'];
  protected readonly documents: EnvironmentDeps['documents'];
  protected readonly live?: EnvironmentDeps['live'];

  constructor(protected readonly deps: EnvironmentDeps) {
    this.clock = deps.clock;
    this.sandbox = deps.sandbox;
    this.documents = deps.documents;
    this.live = deps.live;
    this.launches = new ProjectLaunches(deps);
  }

  /**
   * Null when no repository of the run describes an environment: the agent then works as before. When the base's image
   * does not build, a run whose plan names an environment file works without the image, as with no environment, and
   * keeps the record's setup, hosts and network for its checks; any other run waits for main's environment.
   */
  async prepare(input: EnvironmentInput): Promise<AgentEnvironment | null> {
    const found = await this.locate(input);
    if (!found) {
      return null;
    }
    const { record, mount } = found;
    const signal = this.deps.signal?.(input.key);
    try {
      return await this.prepareIn(input, record, mount, { config: record.config, ref: record.ref });
    } catch (error) {
      if (!(error instanceof ImageBuildFailed)) {
        throw error;
      }
      await this.assertDockerAnswers(signal);
      return this.withoutImage(input, found, error, signal);
    }
  }

  /**
   * Builds the image the environment of `repo` defines at `ref` of the checkout at `repoPath`, or does nothing when it
   * has none. A build that fails rejects (an `ImageBuildFailed` for a Dockerfile that does not build); a built image
   * stays for the next use.
   */
  async buildAt(repo: string, repoPath: string, ref: string): Promise<void> {
    const config = await readEnvironmentConfig(repoPath, ref, await this.deps.checkouts.originOf(repo));
    if (config) {
      // A main build belongs to no run, so its whole output stays in the error the server logs, with no run log file.
      await resolveProjectImage(this.docker, repoPath, repo, config, ref, (_what, text) => Promise.resolve(text));
    }
  }

  /** Keeps the tail of a failed build's output and writes the whole output to the run log file of `key`. */
  private keepFor(key: string): TailKeeper {
    return (what, text) => keptTail(text, runLogPath(root(this.deps.config), key, what));
  }

  /** The environment the checks run in: the run's own commands and setup, in the image the changed files define. */
  protected async prepareForChecks(input: EnvironmentInput): Promise<PreparedEnvironment | null> {
    const found = await this.locate(input);
    if (found) {
      return this.prepareIn(
        input,
        found.record,
        found.mount,
        await checksDefinition(found.mount, found.record, await this.deps.checkouts.originOf(found.record.repo)),
      );
    }
    const mount = input.mounts[0];
    const source = mount
      ? await checksDefinition(mount, null, await this.deps.checkouts.originOf(basename(mount.hostPath)))
      : null;
    if (!mount || !source) {
      return null;
    }
    // A base with no environment has no record to store: the head's setup runs once for these checks and leaves nothing behind.
    const transient: EnvironmentRecord = { repo: basename(mount.hostPath), config: source.config };
    return this.prepareIn(input, transient, mount, source, false);
  }

  /** A build that failed while docker does not answer says nothing of the Dockerfile: it is the docker wait, with its next try. */
  private async assertDockerAnswers(signal?: AbortSignal): Promise<void> {
    try {
      await this.sandbox.run(['info'], undefined, signal);
    } catch {
      signal?.throwIfAborted();
      throw new SwarmloopError('docker is not running', {
        code: ERROR_CODES.DOCKER_UNAVAILABLE,
        category: 'environment',
      });
    }
  }

  /** The agent of a run that changes the environment's files works with no image; any other run records why it waits and stops. */
  private async withoutImage(
    input: EnvironmentInput,
    { record }: { record: EnvironmentRecord },
    failure: ImageBuildFailed,
    signal?: AbortSignal,
  ): Promise<AgentEnvironment> {
    signal?.throwIfAborted();
    if ((input.files ?? []).some((file) => isEnvironmentFile(record.repo, file, failure.file))) {
      return {
        record,
        origins: record.config.hosts ? originHosts(await this.deps.checkouts.originOf(record.repo)) : [],
      };
    }
    const broken: EnvironmentBuildFailure = {
      repository: record.repo,
      file: failure.file,
      content: failure.content,
      output: failure.message,
    };
    await this.documents.putDocument(input.run, ENVIRONMENT_BUILD, JSON.stringify(broken));
    throw new EnvironmentDoesNotBuild(record.repo, failure.file);
  }

  private async locate(input: EnvironmentInput): Promise<{ record: EnvironmentRecord; mount: SandboxMount } | null> {
    const record = await this.record(input);
    if (!record) {
      return null;
    }
    const mount = environmentMount(input.mounts, record.repo);
    return mount ? { record, mount } : null;
  }

  /** The launch of the image `source` defines, with the agent's CLI mounted in it and the record's caches. */
  protected async launchFor(
    runtime: RuntimeName,
    record: EnvironmentRecord,
    mount: SandboxMount,
    source: ImageSource,
    keep: TailKeeper,
    signal?: AbortSignal,
  ): Promise<{ launch: ProjectLaunch; image: string }> {
    if (source.config.dockerfile && !source.ref) {
      throw new SwarmloopError(
        `${record.repo}: environment has no saved base revision. Rebase this run before building its project image.`,
      );
    }
    const docker = this.docker;
    const image = await resolveProjectImage(
      docker,
      mount.hostPath,
      record.repo,
      source.config,
      source.ref ?? 'HEAD',
      keep,
      undefined,
      signal,
    );
    const cliVolume = await this.launches.cliBundle(runtime, agentImage(runtime), signal);
    const hasCerts = await this.launches.probe(image, cliVolume, runtime, signal);
    const launch: ProjectLaunch = {
      image,
      cliVolume,
      path: await imagePath(docker, image, signal),
      certFile: !hasCerts,
      caches: await this.launches.caches(record.repo, record.config.cache, signal),
    };
    return { launch, image };
  }

  /** The image comes from `source`, everything else (setup, hosts, caches) from the record. `store` false leaves the setup's result unstored. */
  private async prepareIn(
    input: EnvironmentInput,
    record: EnvironmentRecord,
    mount: SandboxMount,
    source: ImageSource,
    store = true,
  ): Promise<PreparedEnvironment> {
    const signal = this.deps.signal?.(input.key);
    const { launch, image } = await this.launchFor(
      input.runtime,
      record,
      mount,
      source,
      this.keepFor(input.key),
      signal,
    );
    const origins = record.config.hosts ? originHosts(await this.deps.checkouts.originOf(record.repo)) : [];
    const command = record.config.setup;
    const done = record.setup?.exitCode === 0 && record.setup.command === command && record.setup.image === image;
    if (command && !done) {
      const manifest = { hosts: record.config.hosts?.setup ?? [], origins };
      await this.loadSetupNeeds(input, mount);
      const result = await runShell(this.shellDeps(), input, launch, command, mount, 'setup', undefined, manifest);
      signal?.throwIfAborted();
      record.setup = { command, image, exitCode: result.exitCode, tail: result.tail };
      if (store) {
        await this.documents.putDocument(input.run, ENVIRONMENT, JSON.stringify(record));
        await this.documents.putDocument(input.run, `${ENVIRONMENT}:${record.repo}`, JSON.stringify(record));
      }
    }
    if (record.setup && record.setup.exitCode !== 0) {
      throw new SetupFailed(record.repo, record.setup.exitCode, record.setup.tail);
    }
    const { services } = source.config;
    const named = services !== undefined && Object.keys(services.use).length > 0;
    return {
      launch,
      record: { ...record, image },
      origins,
      ...(named && source.ref ? { services: { config: services, commit: source.ref } } : {}),
      ...(source.head ? { head: source.head } : {}),
    };
  }

  /** The kept needs of the setups of every repository of the run, in one load: the keys it holds are not read again. */
  private async loadSetupNeeds(input: EnvironmentInput, mount: SandboxMount): Promise<void> {
    const names = [
      ...storedProjects(input.run.projects),
      basename(mount.hostPath),
      ...input.mounts.map((item) => basename(item.hostPath)),
    ];
    await this.deps.keptNeeds?.load([...new Set(names)].map(setupWorkKey));
  }

  protected shellDeps(): ShellDeps {
    return {
      root: resolveRepoRoot(this.deps.env().SWARMLOOP_ROOT, __dirname),
      clock: this.clock,
      sandbox: this.sandbox,
      live: this.live,
      halted: this.deps.halted,
      signal: this.deps.signal,
      needs: this.deps.keptNeeds,
    };
  }

  /** The run's stored environment of the first repository that has one. */
  protected record(input: { run: RunEntity; key: string; mounts: SandboxMount[] }): Promise<EnvironmentRecord | null> {
    return readRecord({ documents: this.documents, checkouts: this.deps.checkouts }, input);
  }
}
