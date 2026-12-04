import { basename } from 'path';
import type { SwarmloopEnv } from '../../config/env/env';
import { resolveRepoRoot } from '../../config/env/repo-root';
import type { Clock } from '../../core/clock';
import type { BrowserRunner } from '../checks/browser/check-run';
import { CheckPool, ChecksStopped, outOfMemoryError, runOnceMore, waitingText } from '../checks/check-pool';
import { runShell, type ShellDeps } from './run-shell';
import { SwarmloopError } from '../../core/errors/swarmloop-error';
import type { CheckCommandRepository } from '../../history/commands/check-command.repository';
import type { DocumentRepository } from '../../history/documents/document.repository';
import type { LiveHub } from '../../live/live.hub';
import type { RunEntity } from '../../history/entities';
import type { SandboxMount } from '../../core/files/sandbox-mount';
import type { RuntimeName } from '../../integrations/agent-runtime/agent-runtime';
import type { ProjectLaunch } from '../../sandbox/launch/launch';
import { agentImage } from '../../sandbox/launch/launch';
import { RendererUnavailable } from '../../sandbox/render/renderer-unavailable';
import type { SandboxService } from '../../sandbox/sandbox.service';
import { addCheckRows } from '../checks/check-rows';
import { recordPasses, visitStart, type VisitStart } from '../checks/check-passes';
import { checkRun, originHosts } from './config';
import { flakyPasses, type FlakyPass } from '../checks/browser-flaky';
import { failuresOf, withCommand, type FailureDeps } from '../checks/check-failures';
import { checksFingerprint } from '../checks/fingerprint';
import { recordReturnTree } from '../checks/return-tree';
import { CHECKS_PASS, ENVIRONMENT, readRecord, skipIfPassed } from '../checks/repo-pass';
import { ImageBuildFailed, imagePath, resolveProjectImage } from '../image/project-image';
import { ProjectLaunches } from './launches';
import { checksDefinition, HeadEnvironmentUnreadable, type ImageSource } from '../checks/definition';
import type {
  CheckedRepo,
  CheckFailure,
  EnvironmentInput,
  EnvironmentRecord,
  FailedCommand,
  PreparedEnvironment,
} from './types';

/** The reason a changed definition cannot be checked on, or null for any other error. */
function headFailure(error: unknown): string | null {
  return error instanceof HeadEnvironmentUnreadable || error instanceof ImageBuildFailed ? error.message : null;
}

/** A browser check that failed while the renderer was gone is no failure of the change: the checks wait for the renderer. */
function renderStillDown(repos: CheckedRepo[]): void {
  const down = repos.flatMap((repo) => repo.results).find((result) => result?.rendererDown !== undefined);
  if (down?.rendererDown !== undefined) {
    throw new RendererUnavailable(down.rendererDown);
  }
}

export { ENVIRONMENT };
/** A completed check rejected the code; implementation can repair it using the saved feedback. */
export class RequiredCheckFailed extends SwarmloopError {
  constructor(
    message: string,
    /** The failed commands as data. Empty when only the project files changed. */
    readonly failed: FailedCommand[] = [],
  ) {
    super(message);
  }
}
/** The same check failed again on files no pass has changed: another launch would repeat it. */
export class RequiredCheckRepeated extends RequiredCheckFailed {}

interface EnvironmentDeps {
  env: () => Pick<SwarmloopEnv, 'SWARMLOOP_ROOT' | 'CHECKS_PARALLEL'>;
  clock: Clock;
  sandbox: Pick<SandboxService, 'run' | 'spawn' | 'kill' | 'stateDaemonPath' | 'stats' | 'machine'>;
  documents: Pick<DocumentRepository, 'latestBody' | 'putDocument'>;
  commands: Pick<CheckCommandRepository, 'add' | 'save'>;
  live?: Pick<LiveHub, 'log' | 'changed'>;
  halted?: (key: string) => boolean;
  /** Runs a browser check with its browser and app. */
  browser?: BrowserRunner;
}

/**
 * The agent's toolchain: the project image of the run's base revision, the CLI mounted into it, and the setup that ran
 * once for the run. The checks use the run's own commands in the image the changed files define; the agent never does.
 */
export class ProjectEnvironments {
  private readonly launches: ProjectLaunches;
  private readonly clock: Clock;
  private readonly sandbox: EnvironmentDeps['sandbox'];
  private readonly documents: EnvironmentDeps['documents'];
  private readonly commands: EnvironmentDeps['commands'];
  private readonly live?: EnvironmentDeps['live'];
  private readonly pool: CheckPool;

  constructor(private readonly deps: EnvironmentDeps) {
    this.clock = deps.clock;
    this.sandbox = deps.sandbox;
    this.documents = deps.documents;
    this.commands = deps.commands;
    this.live = deps.live;
    this.pool = new CheckPool({
      checksParallel: () => deps.env().CHECKS_PARALLEL,
      readCores: () => deps.sandbox.machine(),
      clock: deps.clock,
      documents: deps.documents,
      commands: deps.commands,
      live: deps.live,
      halted: deps.halted,
      shell: () => this.shellDeps(),
      browser: deps.browser,
    });
    this.launches = new ProjectLaunches(deps);
  }

  /** Takes the waiting check commands of a run out of the line. */
  protected stopWaiting(key: string): void {
    this.pool.stopWaiting(key);
  }

  /** Null when no repository of the run describes an environment: the agent then works as before. */
  async prepare(input: EnvironmentInput): Promise<PreparedEnvironment | null> {
    const found = await this.locate(input);
    if (!found) {
      return null;
    }
    const { record, mount } = found;
    return this.prepareIn(input, record, mount, { config: record.config, ref: record.ref });
  }

  /** The environment the checks run in: the run's own commands and setup, in the image the changed files define. */
  protected async prepareForChecks(input: EnvironmentInput): Promise<PreparedEnvironment | null> {
    const found = await this.locate(input);
    if (!found) {
      return null;
    }
    const { record, mount } = found;
    return this.prepareIn(input, record, mount, await checksDefinition(mount, record));
  }

  private async locate(input: EnvironmentInput): Promise<{ record: EnvironmentRecord; mount: SandboxMount } | null> {
    const record = await this.record(input);
    if (!record) {
      return null;
    }
    const mount = input.mounts.find((item) => basename(item.hostPath) === record.repo) ?? input.mounts[0];
    return mount ? { record, mount } : null;
  }

  /** The launch of the image `source` defines, with the agent's CLI mounted in it and the record's caches. */
  protected async launchFor(
    runtime: RuntimeName,
    record: EnvironmentRecord,
    mount: SandboxMount,
    source: ImageSource,
  ): Promise<{ launch: ProjectLaunch; image: string }> {
    if (source.config.dockerfile && !source.ref) {
      throw new SwarmloopError(
        `${record.repo}: environment has no saved base revision. Rebase this run before building its project image.`,
      );
    }
    const docker = (args: string[], timeoutMs?: number) => this.sandbox.run(args, timeoutMs);
    const image = await resolveProjectImage(docker, mount.hostPath, record.repo, source.config, source.ref);
    const cliVolume = await this.launches.cliBundle(runtime, agentImage(runtime));
    const hasCerts = await this.launches.probe(image, cliVolume, runtime);
    const launch: ProjectLaunch = {
      image,
      cliVolume,
      path: await imagePath(docker, image),
      certFile: !hasCerts,
      caches: await this.launches.caches(record.repo, record.config.cache),
    };
    return { launch, image };
  }

  /** The image comes from `source`, everything else (setup, hosts, caches) from the record. */
  private async prepareIn(
    input: EnvironmentInput,
    record: EnvironmentRecord,
    mount: SandboxMount,
    source: ImageSource,
  ): Promise<PreparedEnvironment> {
    const { launch, image } = await this.launchFor(input.runtime, record, mount, source);
    const origins = record.config.hosts ? await originHosts(mount.hostPath) : [];
    const command = record.config.setup;
    const done = record.setup?.exitCode === 0 && record.setup.command === command && record.setup.image === image;
    if (command && !done) {
      const manifest = { hosts: record.config.hosts?.setup ?? [], origins };
      const result = await runShell(this.shellDeps(), input, launch, command, mount, 'setup', undefined, manifest);
      record.setup = { command, image, exitCode: result.exitCode, tail: result.tail };
      await this.documents.putDocument(input.run, ENVIRONMENT, JSON.stringify(record));
      await this.documents.putDocument(input.run, `${ENVIRONMENT}:${record.repo}`, JSON.stringify(record));
    }
    if (record.setup && record.setup.exitCode !== 0) {
      throw new SwarmloopError(
        `${record.repo} environment setup failed (exit ${record.setup.exitCode}):\n${record.setup.tail}`,
      );
    }
    return { launch, record: { ...record, image }, origins };
  }

  /**
   * Server-owned completion gate. Each repository uses its own frozen commands, in the image its changed files define. Every command runs, up to
   * CHECKS_PARALLEL at once, and a failure of one does not stop the others: the error names all of them. A command
   * with `paths` is skipped, unless the last return named it (`named`), when the run's diff does not touch them or when
   * it passed earlier in this run on the same files under them; a change outside every `paths` list runs all.
   */
  async check(
    input: EnvironmentInput,
    named: FailedCommand[] = [],
  ): Promise<{ passed: number; total: number; flaky: FlakyPass[] }> {
    const attemptId = input.run.activeAttempt ?? '';
    const repos: CheckedRepo[] = [];
    const starts = new Map<CheckedRepo, VisitStart>();
    const failures: CheckFailure[] = [];
    const flaky: FlakyPass[] = [];
    let passed = 0;
    let total = 0;
    for (const mount of input.mounts) {
      let prepared: PreparedEnvironment | null;
      try {
        prepared = await this.prepareForChecks({ ...input, mounts: [mount] });
      } catch (error) {
        const reason = headFailure(error);
        if (reason === null) throw error;
        failures.push({ repo: basename(mount.hostPath), body: `${basename(mount.hostPath)}: ${reason}`, repeated: '' });
        continue;
      }
      const entries = prepared?.record.config.checks ?? [];
      if (!prepared || entries.length === 0) {
        continue;
      }
      const fingerprint = await this.fingerprint(input, prepared);
      const skipped = await skipIfPassed({ documents: this.documents, live: this.live }, input, prepared, fingerprint);
      const start = skipped ? null : await visitStart(mount, prepared, (args, ms) => this.sandbox.run(args, ms));
      const { rows, byPaths } = await addCheckRows(
        { documents: this.documents, commands: this.commands, live: this.live },
        { input, mount, prepared, named, skipped, offset: total, start },
      );
      total += entries.length;
      passed += skipped ? entries.length : byPaths;
      if (!skipped && rows.length > 0) {
        const repo: CheckedRepo = { mount, prepared, fingerprint, rows, results: [] };
        repos.push(repo);
        if (start) {
          starts.set(repo, start);
        }
      }
    }
    await this.pool.runAll(input, attemptId, repos);
    renderStillDown(repos);
    for (const repo of repos) {
      const judged = await this.judged(input, repo, starts.get(repo) ?? null);
      failures.push(...judged.failures);
      flaky.push(...judged.flaky);
      passed += judged.passed;
    }
    if (failures.length > 0) {
      const body = failures.map((failure) => failure.body).join('\n\n');
      await this.documents.putDocument(input.run, 'return', `## checks\n${body}\n`);
      await recordReturnTree(this.documents, input.run, input.mounts);
      const repeated = failures.find((failure) => failure.repeated);
      const failed = failures.flatMap((failure) => (failure.failed ? [failure.failed] : []));
      throw repeated ? new RequiredCheckRepeated(repeated.repeated) : new RequiredCheckFailed(body, failed);
    }
    return { passed, total, flaky };
  }

  /** Records the passes of a repository, and what its commands answered: its failures, its flaky passes and how many passed. */
  private async judged(
    input: EnvironmentInput,
    repo: CheckedRepo,
    start: VisitStart | null,
  ): Promise<{ failures: CheckFailure[]; flaky: FlakyPass[]; passed: number }> {
    await recordPasses({ clock: this.clock, documents: this.documents }, input, repo, start);
    const failures = await failuresOf(this.failureDeps(), input, repo);
    if (failures.length > 0) {
      return { failures, flaky: [], passed: 0 };
    }
    const flaky = await flakyPasses(this.failureDeps(), input, repo);
    await this.documents.putDocument(
      input.run,
      `${CHECKS_PASS}:${repo.prepared.record.repo}`,
      JSON.stringify({
        generation: input.run.generation,
        fingerprint: repo.fingerprint,
        step: input.step,
        at: this.clock.iso(),
      }),
    );
    return { failures, flaky, passed: repo.rows.length };
  }

  /**
   * Runs the named failed commands again, one after the other, in the image `check` uses: the one the changed files define. A command the project
   * no longer lists, and a browser check, is dropped. Records nothing: the full checks step stays the only gate. Returns the ones still red.
   */
  async rerun(input: EnvironmentInput, failed: FailedCommand[]): Promise<FailedCommand[]> {
    const red: FailedCommand[] = [];
    for (const mount of failed.length > 0 ? input.mounts : []) {
      let prepared: PreparedEnvironment | null;
      try {
        prepared = await this.prepareForChecks({ ...input, mounts: [mount] });
      } catch (error) {
        const reason = headFailure(error);
        if (reason === null) throw error;
        const repo = basename(mount.hostPath);
        red.push(
          ...failed.filter((item) => item.repo === repo).map(({ command }) => ({ repo, command, tail: reason })),
        );
        continue;
      }
      if (!prepared) {
        continue;
      }
      const repo = prepared.record.repo;
      // A browser check needs the renderer and the app, which only the checks step gives it: that step judges it.
      const listed = (prepared.record.config.checks ?? [])
        .filter((entry) => typeof entry === 'string' || entry.browser !== true)
        .map(checkRun);
      for (const { command } of failed.filter((item) => item.repo === repo && listed.includes(item.command))) {
        const result = await this.pool.withPlace(
          input,
          (ahead) => this.live?.log({ key: input.key, step: input.step, body: `${waitingText(ahead)}\n` }),
          (place, cpuSlice) =>
            runOnceMore(this.shellDeps(), input, prepared.launch, command, mount, undefined, place, cpuSlice),
        );
        if (!result) {
          throw new ChecksStopped();
        }
        if (result.outOfMemoryBytes !== undefined) {
          throw outOfMemoryError(repo, command, result.outOfMemoryBytes);
        }
        if (result.exitCode !== 0) {
          red.push({ repo, command, tail: withCommand(command, result.tail) });
        }
      }
    }
    return red;
  }

  private shellDeps(): ShellDeps {
    return {
      root: resolveRepoRoot(this.deps.env().SWARMLOOP_ROOT, __dirname),
      clock: this.clock,
      sandbox: this.sandbox,
      live: this.live,
      halted: this.deps.halted,
    };
  }

  private failureDeps(): FailureDeps {
    return {
      clock: this.clock,
      documents: this.documents,
      fingerprint: (input, prepared) => this.fingerprint(input, prepared),
    };
  }

  private fingerprint(input: EnvironmentInput, prepared: PreparedEnvironment): Promise<string> {
    return checksFingerprint(input, prepared, (args, timeoutMs) => this.sandbox.run(args, timeoutMs));
  }

  /** The run's stored environment of the first repository that has one. */
  protected record(input: { run: RunEntity; key: string; mounts: SandboxMount[] }): Promise<EnvironmentRecord | null> {
    return readRecord({ documents: this.documents }, input);
  }
}
