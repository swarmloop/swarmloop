import { basename } from 'path';
import { besideServices } from '../checks/beside-services';
import { CheckPool, ChecksStopped, entryOf, outOfMemoryError, runOnceMore } from '../checks/check-pool';
import { checkKeys, checkNeed } from '../checks/places/check-need';
import { checkNames } from '../checks/check-names';
import { SwarmloopError } from '../../core/errors/swarmloop-error';
import type { SandboxMount } from '../../core/files/sandbox-mount';
import { RendererUnavailable } from '../../sandbox/render/renderer-unavailable';
import { addCheckRows, checkBase, forcedCommand, untouchedPaths } from '../checks/check-rows';
import { pipelineNamed, type WaitsFor } from '../checks/pipeline-named';
import { rendererSamples } from '../checks/browser/renderer-samples';
import { recordPasses, visitStart, type VisitStart } from '../checks/check-passes';
import type { CheckEntry } from '../image/manifest-types';
import { checkCores, checkRun } from './config';
import { flakyPasses, type FlakyPass } from '../checks/browser-flaky';
import { failuresOf, withCommand, type FailureDeps } from '../checks/check-failures';
import { checksFingerprint } from '../checks/fingerprint';
import { CHECKS_PASS, ENVIRONMENT, skipIfPassed } from '../checks/repo-pass';
import { ImageBuildFailed } from '../image/project-image';
import { HeadEnvironmentUnreadable } from '../checks/definition';
import { architectureFailure } from './sections/architecture-section';
import { ProjectPreparation, SetupFailed, type EnvironmentDeps } from './preparation';
import type { CheckedRepo, CheckFailure, EnvironmentInput, FailedCommand, PreparedEnvironment } from './types';

/** The failed commands of one repository to run again, each with the name its kept need is under. */
interface Rerun {
  prepared: PreparedEnvironment;
  mount: SandboxMount;
  commands: RerunCommand[];
}

interface RerunCommand {
  command: string;
  name: string;
  entry: CheckEntry;
}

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
export class RequiredCheckRepeated extends RequiredCheckFailed {
  constructor(
    message: string,
    /** What every failed check of the pass said: the notes the step stores. */
    readonly notes: string = message,
  ) {
    super(message);
  }
}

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
      checksParallel: () => deps.env().CHECKS_PARALLEL ?? Infinity,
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
      room: deps.sandbox.room,
      needs: deps.keptNeeds,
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
   * with `paths` is skipped when the run's diff does not touch them or when it passed earlier in this run on the same
   * files under them, unless a failed pipeline named it and it has not passed in the run since (`waits`). A change outside
   * every `paths` list skips them too, and a change under `docs` (files no command reads unless its own `paths` name them)
   * does the same. A command without `paths` is skipped when it passed earlier in this run on the very tree this visit
   * starts on. A browser check that keeps state files runs on every visit while the run has state looks.
   */
  async check(input: EnvironmentInput): Promise<{
    passed: number;
    total: number;
    flaky: FlakyPass[];
    /** The tree each prepared repository was captured at, by its host path: the tree the checks read the screens from. */
    trees?: Record<string, string>;
  }> {
    const attemptId = input.run.activeAttempt ?? '';
    const waits = await this.namedByPipeline(input);
    const repos: CheckedRepo[] = [];
    const starts = new Map<CheckedRepo, VisitStart>();
    const failures: CheckFailure[] = [];
    const flaky: FlakyPass[] = [];
    let passed = 0;
    let total = 0;
    const { mounted, trees } = await this.prepareMounts(input, failures);
    // The state looks are decided once, with the trees this visit captured, before any check row is added.
    const decided = { ...input, stateLooks: input.stateLooksAt ? await input.stateLooksAt(trees) : input.stateLooks };
    for (const { mount, prepared } of mounted) {
      failures.push(...(await this.sectionFailures(mount, prepared)));
      const entries = prepared?.record.config.checks ?? [];
      if (!prepared || entries.length === 0) {
        continue;
      }
      const fingerprint = await this.fingerprint(decided, prepared);
      // A repository with a command that is forced (see `forcedCommand`) is never skipped as a whole, as that command must run.
      const keeps = entries.some((entry) => forcedCommand(decided, waits, prepared.record.repo, entry));
      const skipped =
        !keeps && (await skipIfPassed({ documents: this.documents, live: this.live }, decided, prepared, fingerprint));
      const start = skipped ? null : await visitStart(mount, prepared, (args, ms) => this.sandbox.run(args, ms));
      const { rows, byPaths } = await addCheckRows(
        { documents: this.documents, commands: this.commands, live: this.live },
        { input: decided, mount, prepared, waits, skipped, offset: total, start },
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
    await this.loadNeeds(repos);
    await this.pool.runAll(input, attemptId, repos);
    renderStillDown(repos);
    for (const repo of repos) {
      const judged = await this.judged(input, repo, starts.get(repo) ?? null);
      failures.push(...judged.failures);
      flaky.push(...judged.flaky);
      passed += judged.passed;
    }
    this.throwFailures(failures);
    return { passed, total, flaky, trees };
  }

  /**
   * Prepares each judged mount before any check row is added, and records the tree it was captured at: the tree the checks read
   * its screens from. A mount whose preparation fails is a failure of the pass, and no other mount is held back by it.
   */
  private async prepareMounts(
    input: EnvironmentInput,
    failures: CheckFailure[],
  ): Promise<{
    mounted: { mount: SandboxMount; prepared: PreparedEnvironment | null }[];
    trees: Record<string, string>;
  }> {
    const mounted: { mount: SandboxMount; prepared: PreparedEnvironment | null }[] = [];
    const trees: Record<string, string> = {};
    for (const mount of input.mounts) {
      // A read-only copy is mounted in the containers, so a check can read it, but it is never judged, as `rerunnable` does.
      if (mount.scratch) continue;
      let prepared: PreparedEnvironment | null;
      try {
        prepared = await this.prepareForChecks({ ...input, mounts: [mount] });
      } catch (error) {
        const reason = headFailure(error);
        if (reason === null) throw error;
        failures.push({ repo: basename(mount.hostPath), body: `${basename(mount.hostPath)}: ${reason}`, repeated: '' });
        continue;
      }
      if (prepared?.head) trees[mount.hostPath] = prepared.head.tree;
      mounted.push({ mount, prepared });
    }
    return { mounted, trees };
  }

  /** Throws the failed checks of the pass as one error: none when there are none. */
  private throwFailures(failures: CheckFailure[]): void {
    if (failures.length === 0) return;
    // A services failure is said first: it is one failure for the checks that needed the services, not a command's.
    const ordered = [
      ...failures.filter((failure) => failure.services),
      ...failures.filter((failure) => !failure.services),
    ];
    const body = ordered.map((failure) => failure.body).join('\n\n');
    const repeated = ordered.find((failure) => failure.repeated);
    const failed = ordered.flatMap((failure) => failure.failed ?? []);
    throw repeated ? new RequiredCheckRepeated(repeated.repeated, body) : new RequiredCheckFailed(body, failed);
  }

  /** The kept needs of every check command and service of the pass, in one load: the keys held are not read again. */
  private async loadNeeds(repos: CheckedRepo[]): Promise<void> {
    if (repos.length > 0) {
      await this.deps.keptNeeds?.load(
        repos.flatMap((repo) =>
          checkKeys(
            repo,
            repo.rows.map((row) => ({ name: row.name ?? row.command, entry: entryOf(repo, row) })),
          ),
        ),
      );
    }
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
   * The matcher of the commands a failed pipeline named that have not passed in the run since. It is read once per call of
   * `check` or of a rerun, and the commands are matched against it in memory.
   */
  async namedByPipeline(input: EnvironmentInput): Promise<WaitsFor> {
    return pipelineNamed(this.documents, input.run.id);
  }

  /**
   * Runs the failed commands again, one after the other, in the image `check` uses: the one the changed files define. A command the project
   * no longer lists, a browser check, and a command whose `paths` the change does not touch (unless `waits`) is dropped. Records nothing: the
   * full checks step stays the only gate. Returns the ones still red.
   * Each command takes a place in the room as a check does, with the kept needs of the commands and their services read in one load.
   */
  async rerun(input: EnvironmentInput, failed: FailedCommand[], waits: WaitsFor): Promise<FailedCommand[]> {
    const red: FailedCommand[] = [];
    const reruns = await this.rerunnable(input, failed, red, waits);
    if (reruns.length > 0) {
      await this.deps.keptNeeds?.load(
        reruns.flatMap(({ prepared, mount, commands }) => checkKeys({ prepared, mount }, commands)),
      );
    }
    for (const at of reruns) {
      for (const command of at.commands) {
        const again = await this.runAgain(input, at, command);
        if (again) {
          red.push(again);
        }
      }
    }
    return red;
  }

  /** The repositories with commands to run again, prepared. A head that cannot be prepared makes its failed commands red in `red`. */
  private async rerunnable(
    input: EnvironmentInput,
    failed: FailedCommand[],
    red: FailedCommand[],
    waits: WaitsFor,
  ): Promise<Rerun[]> {
    const reruns: Rerun[] = [];
    for (const mount of failed.length > 0 ? input.mounts : []) {
      // A read-only copy is never checked: it is not prepared for checks, and its changes are not checked either.
      if (mount.scratch) continue;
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
      const { record } = prepared;
      const entries = record.config.checks ?? [];
      const names = checkNames(entries);
      const base = checkBase(input, record);
      const commands: RerunCommand[] = [];
      for (const { command } of failed.filter((item) => item.repo === record.repo)) {
        // A browser check needs the renderer and the app, which only the checks step gives it: that step judges it.
        const at = entries.findIndex(
          (entry) => checkRun(entry) === command && (typeof entry === 'string' || entry.browser !== true),
        );
        if (at < 0) {
          continue;
        }
        const untouched = await untouchedPaths(mount, entries[at], waits(record.repo, command), base);
        if (untouched === null) {
          commands.push({ command, name: names[at], entry: entries[at] });
        }
      }
      reruns.push({ prepared, mount, commands });
    }
    return reruns;
  }

  /** Runs one failed command again in a place of the line, and gives it back when it is still red. */
  private async runAgain(
    input: EnvironmentInput,
    at: Rerun,
    { command, name, entry }: RerunCommand,
  ): Promise<FailedCommand | null> {
    const { prepared, mount } = at;
    const repo = prepared.record.repo;
    const attemptId = input.run.activeAttempt ?? '';
    const result = await this.pool.withPlace(
      input,
      { ...checkCores(entry), memory: checkNeed(this.deps.keptNeeds, at, { name, entry }) },
      (text) => this.live?.log({ key: input.key, step: input.step, body: `${text}\n` }),
      (place, cpuSlice, start) =>
        besideServices(this.deps, input, attemptId, { prepared, mount, cpuSlice, start, entry }, (on) =>
          runOnceMore(
            this.shellDeps(),
            { ...input, start, checkName: name, ...(on ? { network: on.network } : {}) },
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
    return result.exitCode === 0 ? null : { repo, command, tail: withCommand(command, result.tail) };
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
