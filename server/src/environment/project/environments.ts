import { basename } from 'path';
import { CheckPool, ChecksStopped, outOfMemoryError, runOnceMore, waitingText } from '../checks/check-pool';
import type { SandboxMount } from '../../core/files/sandbox-mount';
import { SwarmloopError } from '../../core/errors/swarmloop-error';
import { RendererUnavailable } from '../../sandbox/render/renderer-unavailable';
import { addCheckRows, keepsStateFiles } from '../checks/check-rows';
import { rendererSamples } from '../checks/browser/renderer-samples';
import { recordPasses, visitStart, type VisitStart } from '../checks/check-passes';
import { checkCores, checkRun } from './config';
import { flakyPasses, type FlakyPass } from '../checks/browser-flaky';
import { failuresOf, withCommand, type FailureDeps } from '../checks/check-failures';
import { checksFingerprint } from '../checks/fingerprint';
import { recordReturnTree } from '../checks/return-tree';
import { CHECKS_PASS, ENVIRONMENT, skipIfPassed } from '../checks/repo-pass';
import { ImageBuildFailed } from '../image/project-image';
import { HeadEnvironmentUnreadable } from '../checks/definition';
import { architectureFailure } from './sections/architecture-section';
import { ProjectPreparation, SetupFailed, type EnvironmentDeps } from './preparation';
import type { CheckedRepo, CheckFailure, EnvironmentInput, FailedCommand, PreparedEnvironment } from './types';

/** The reason a changed definition cannot be checked on, or null for any other error. */
function headFailure(error: unknown): string | null {
  return error instanceof HeadEnvironmentUnreadable || error instanceof ImageBuildFailed || error instanceof SetupFailed
    ? error.message
    : null;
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

/**
 * The agent's toolchain and the gate that checks the run's work. The checks use the run's own commands in the image the
 * changed files define; the agent never does.
 */
export class ProjectEnvironments extends ProjectPreparation {
  private readonly commands: EnvironmentDeps['commands'];
  private readonly pool: CheckPool;

  constructor(deps: EnvironmentDeps) {
    super(deps);
    this.commands = deps.commands;
    this.pool = new CheckPool({
      config: deps.config,
      checksParallel: () => deps.env().CHECKS_PARALLEL,
      readCores: () => deps.sandbox.machine(),
      holdCores: (cores) => deps.sandbox.holdCores(cores),
      sampleRenderer: (samples, index) => rendererSamples({ sandbox: deps.sandbox, clock: deps.clock }, samples, index),
      clock: deps.clock,
      documents: deps.documents,
      commands: deps.commands,
      live: deps.live,
      halted: deps.halted,
      shell: () => this.shellDeps(),
      browser: deps.browser,
      services: deps.services,
      networks: deps.networks,
    });
  }

  /** The browser turns taken end before the server stops, and a turn taken later is refused. */
  async onModuleDestroy(): Promise<void> {
    await this.pool.close();
  }

  /** Takes the waiting check commands of a run out of the line. */
  protected stopWaiting(key: string): void {
    this.pool.stopWaiting(key);
  }

  /**
   * Server-owned completion gate. Each repository uses its own frozen commands, in the image its changed files define. Every command runs, up to
   * CHECKS_PARALLEL at once, and a failure of one does not stop the others: the error names all of them. A command
   * with `paths` is skipped, unless the last return named it (`named`), when the run's diff does not touch them or when
   * it passed earlier in this run on the same files under them. A change outside every `paths` list skips them too, and a
   * change under `docs` (files no command reads unless its own `paths` name them) does the same. A command without `paths`
   * is skipped when it passed earlier in this run on the very tree this visit starts on. A browser check that keeps state
   * files runs on every visit while the run has state looks.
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
      failures.push(...(await this.sectionFailures(mount, prepared)));
      const entries = prepared?.record.config.checks ?? [];
      if (!prepared || entries.length === 0) {
        continue;
      }
      const fingerprint = await this.fingerprint(input, prepared);
      // A repository with a browser check that keeps state files is never skipped as a whole, as that check must run.
      const keeps = entries.some((entry) => keepsStateFiles(input, entry));
      const skipped =
        !keeps && (await skipIfPassed({ documents: this.documents, live: this.live }, input, prepared, fingerprint));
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

  /** The failure of the head's architecture section as a list: empty when the section holds or the head was not read. */
  private async sectionFailures(mount: SandboxMount, prepared: PreparedEnvironment | null): Promise<CheckFailure[]> {
    const failure = prepared && (await architectureFailure(mount, prepared));
    return failure ? [failure] : [];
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
      const listed = (prepared.record.config.checks ?? []).filter(
        (entry) => typeof entry === 'string' || entry.browser !== true,
      );
      const rerunnable = failed.filter(
        (item) => item.repo === repo && listed.some((entry) => checkRun(entry) === item.command),
      );
      const attemptId = input.run.activeAttempt ?? '';
      for (const { command } of rerunnable) {
        const result = await this.pool.withPlace(
          input,
          checkCores(listed.find((entry) => checkRun(entry) === command)),
          (ahead) => this.live?.log({ key: input.key, step: input.step, body: `${waitingText(ahead)}\n` }),
          (place, cpuSlice) =>
            this.pool.besideServices(input, attemptId, { prepared, mount, cpuSlice }, (on) =>
              runOnceMore(
                this.shellDeps(),
                { ...input, ...(on ? { network: on.network } : {}) },
                on ? { ...prepared.launch, services: on.services } : prepared.launch,
                command,
                mount,
                undefined,
                place,
                cpuSlice,
              ),
            ),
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

  private failureDeps(): FailureDeps {
    return {
      clock: this.clock,
      documents: this.documents,
      fingerprint: (input, prepared) => this.fingerprint(input, prepared),
    };
  }

  private fingerprint(input: EnvironmentInput, prepared: PreparedEnvironment): Promise<string> {
    return checksFingerprint(
      input,
      prepared,
      (args, timeoutMs) => this.sandbox.run(args, timeoutMs),
      this.deps.env().SWARMLOOP_BUILD_REVISION,
    );
  }
}
