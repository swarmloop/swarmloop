import type { Clock } from '../../core/clock';
import { checkOutputPath } from '../../core/output/check-output';
import { STOP_NOTE } from '../../contract/states/run-state';
import { SwarmloopError } from '../../core/errors/swarmloop-error';
import type { CheckCommandRepository } from '../../history/commands/check-command.repository';
import type { DocumentRepository } from '../../history/documents/document.repository';
import type { CheckCommandEntity } from '../../history/entities';
import type { LiveHub } from '../../live/live.hub';
import type { SandboxMount } from '../../core/files/sandbox-mount';
import type { CheckNetworks } from '../../sandbox/containers/check-network';
import type { ProjectLaunch } from '../../sandbox/launch/launch';
import type { CheckedRepo, CheckOutcome, CheckResult, EnvironmentInput, PreparedEnvironment } from '../project/types';
import { checkServicesInput } from '../services/check-input';
import { ServicesFailed } from '../services/failed';
import type { ProjectServices } from '../services/with-services';
import { CheckSlots } from './check-slots';
import { CheckCapacity } from './check-capacity';
import type { CpuSlice } from '../../sandbox/launch/types';
import { checkCores, checkRun } from '../project/config';
import type { CheckEntry } from '../image/manifest-types';
import { runShell, type ShellDeps } from '../project/run-shell';
import type { ShellInput } from '../project/shell-launch';
import type { BrowserEntry, BrowserLaunch, BrowserRunner } from './browser/check-run';
import { ArtifactTurns } from './browser/folder-turns';
import { artifactsPath } from './browser/keep-artifacts';

const GB = 1024 ** 3;

interface CheckPoolDeps {
  checksParallel: () => number;
  /** Reads the cores Docker has, so the cores a command takes are known before it takes a place. */
  readCores?: () => Promise<{ cpus: number } | undefined>;
  /** Keeps cores from the agents and setup that start while a browser check's browser uses them, and runs the renderer on them. Gives them back once. */
  holdCores?: (cores: number[]) => Promise<() => Promise<void>>;
  clock: Clock;
  documents: Pick<DocumentRepository, 'putDocument'>;
  commands: Pick<CheckCommandRepository, 'save'>;
  live?: Pick<LiveHub, 'changed' | 'log'>;
  halted?: (key: string) => boolean;
  shell: () => ShellDeps;
  /** Runs a browser check with the browser and the app it needs. Without it a browser check runs as any check. */
  browser?: BrowserRunner;
  /** Starts the project's services beside a check command that has them. Without it, or without `networks`, a check runs as any check. */
  services?: Pick<ProjectServices, 'withServices'>;
  /** The check network a command with services joins. */
  networks?: Pick<CheckNetworks, 'withNetwork'>;
}

/** What a command runs beside: the check network its services are on, and the launch of its services. */
interface BesideServices {
  network: string;
  services: NonNullable<ProjectLaunch['services']>;
}

/** The entry of the project's config that a row runs. */
function entryOf(repo: CheckedRepo, row: CheckCommandEntity): CheckEntry | undefined {
  return repo.prepared.record.config.checks.find((item) => checkRun(item) === row.command);
}

/** The browser entry of a row, or undefined for a check without `browser`. */
function browserEntryOf(repo: CheckedRepo, row: CheckCommandEntity): BrowserEntry | undefined {
  const entry = entryOf(repo, row);
  return typeof entry === 'object' && entry.browser === true ? { row, artifacts: entry.artifacts } : undefined;
}

/** What a command that waits for a free place shows. */
export function waitingText(ahead: number): string {
  return `waiting for a free check slot (${ahead} ahead)`;
}

/** Gigabytes with at most one decimal and no trailing `.0`. */
function gigabytes(bytes: number): string {
  return String(Math.round((bytes / GB) * 10) / 10);
}

export function outOfMemoryError(repo: string, name: string, killedAt: number): SwarmloopError {
  return new SwarmloopError(
    `${repo} ${name} ran out of memory at ${gigabytes(killedAt)} GB: give Docker more memory or lower RESERVE_MEMORY_GB`,
    { category: 'environment' },
  );
}

/**
 * Runs a check command. When its container ran out of memory it runs once more under the same cap. A kill by a Stop
 * is not a memory kill, so it is never run again.
 */
export async function runOnceMore(
  deps: ShellDeps,
  input: EnvironmentInput,
  launch: CheckedRepo['prepared']['launch'],
  command: string,
  mount: CheckedRepo['mount'],
  check?: { index: number; file: string; name?: string },
  place?: number,
  cpuSlice?: CpuSlice | null,
): Promise<Awaited<ReturnType<typeof runShell>>> {
  const first = await runShell(deps, input, launch, command, mount, 'checks', check, undefined, place, cpuSlice);
  if (first.outOfMemoryBytes === undefined) {
    return first;
  }
  return runShell(deps, input, launch, command, mount, 'checks', check, undefined, place, cpuSlice);
}

/** A Stop took check commands out of the line before they started: the checks did not run. */
export class ChecksStopped extends SwarmloopError {
  constructor() {
    super(STOP_NOTE);
  }
}

/** Runs the check commands of every repository, and runs a command that ran out of memory once more. */
export class CheckPool {
  private readonly slots: CheckSlots;
  private readonly capacity: CheckCapacity;
  /** Browser checks that write to one artifacts folder take turns, so one never keeps or removes the files of another. */
  private readonly turns = new ArtifactTurns();

  constructor(private readonly deps: CheckPoolDeps) {
    this.capacity = new CheckCapacity(deps.readCores);
    this.slots = new CheckSlots(deps.checksParallel, () => this.capacity.cpus(), deps.halted);
  }

  /** Waits for the folder turns taken; a turn taken after it is refused. */
  close(): Promise<void> {
    return this.turns.close();
  }

  /** Takes the waiting commands of a run out of the line, so they never start. */
  stopWaiting(key: string): void {
    this.slots.drop(key);
  }

  /**
   * Runs `fn` in a place of the line, with the cores its command takes as its own. A browser check's place also holds the
   * cores of its browser until `fn` ends, so no check takes them and no agent or setup that starts meanwhile gets them,
   * and the renderer's browser runs on them: the hold is made before `fn` starts and given back before the place is.
   * Null when a Stop took the command out of the line.
   */
  async withPlace<T>(
    input: EnvironmentInput,
    need: { command: number; browser: number },
    onAhead: (ahead: number) => void,
    fn: (place: number, cpuSlice?: CpuSlice | null) => Promise<T>,
    ready?: Promise<unknown>,
  ): Promise<T | null> {
    try {
      if (this.deps.readCores) await this.capacity.enter();
      const taken = await this.slots.take(input.key, need.command + need.browser, onAhead, {
        age: input.run.createdAt,
        fixesMain: Boolean(input.run.fixesMain),
        ready,
      });
      if (!taken) return null;
      const own = taken.cores?.slice(0, need.command);
      const browserCores = taken.cores?.slice(need.command) ?? [];
      const releaseBrowser = browserCores.length > 0 ? await this.deps.holdCores?.(browserCores) : undefined;
      try {
        return await fn(taken.place, own ? { cores: own } : null);
      } finally {
        if (releaseBrowser) await releaseBrowser();
        taken.release();
      }
    } finally {
      if (this.deps.readCores) this.capacity.leave();
    }
  }

  /**
   * Runs `run` with the services the check's prepared environment names started on a check network of its own, inside
   * the place the caller holds: the check and its services are one start and the services take no cores of their own.
   * Without services it calls `run()` and opens no network. A service that does not start is a failed command with its
   * message, as a command that exits with a code is.
   */
  async besideServices(
    input: EnvironmentInput,
    attemptId: string,
    at: { prepared: PreparedEnvironment; mount: SandboxMount; cpuSlice?: CpuSlice | null },
    run: (on?: BesideServices) => Promise<CheckOutcome>,
  ): Promise<CheckOutcome> {
    const { services, networks } = this.deps;
    if (!at.prepared.services || !services || !networks) {
      return run();
    }
    const { key, step } = input;
    try {
      return await networks.withNetwork(key, input.runtime, (network) =>
        services.withServices(
          { ...checkServicesInput({ key, step, attemptId, ...at, cpuSlice: at.cpuSlice ?? null }), network },
          (scope) => run(scope && { network: network.name, services: scope.launch }),
        ),
      );
    } catch (error) {
      if (error instanceof ServicesFailed) {
        return { exitCode: 1, tail: error.message };
      }
      throw error;
    }
  }

  /**
   * Runs the commands of every repository in the one line of places of the whole server: each check on the cores it names, at most CHECKS_PARALLEL. The
   * line serves the oldest run first, so every checks step of a run keeps its place, a step that runs again too. A repository's browser checks are in the
   * line from the start, right behind its other checks, and start once those have ended, because their serve command builds in the worktree those checks
   * use. Waits for all of them, then throws the first error, or ChecksStopped when a Stop took a command out of the line.
   */
  async runAll(input: EnvironmentInput, attemptId: string, repos: CheckedRepo[]): Promise<void> {
    const errors: unknown[] = [];
    this.deps.live?.changed({ kind: 'check', key: input.key, step: input.step });
    let stopped = false;
    const run = async (repo: CheckedRepo, row: CheckCommandEntity, othersEnded?: Promise<unknown>): Promise<void> => {
      try {
        const result = await this.runCommand(input, attemptId, repo, row, othersEnded);
        if (result) {
          repo.results[repo.rows.indexOf(row)] = result;
        } else {
          stopped = true;
        }
      } catch (error) {
        errors.push(error);
      }
    };
    await Promise.all(
      repos.map(async (repo) => {
        const isBrowser = (row: CheckCommandEntity) => this.browserEntry(repo, row) !== undefined;
        // The other checks reach the line before the browser checks, so a browser check is right behind them.
        const others = Promise.all(repo.rows.filter((row) => !isBrowser(row)).map((row) => run(repo, row)));
        const browsers = repo.rows.filter(isBrowser).map((row) => run(repo, row, others));
        await Promise.all([others, ...browsers]);
      }),
    );
    if (stopped) {
      throw new ChecksStopped();
    }
    if (errors.length > 0) {
      throw errors[0];
    }
  }

  /** The browser entry of a row when browser checks run here, else undefined. */
  private browserEntry(repo: CheckedRepo, row: CheckCommandEntity): BrowserEntry | undefined {
    return this.deps.browser ? browserEntryOf(repo, row) : undefined;
  }

  private async runCommand(
    input: EnvironmentInput,
    attemptId: string,
    repo: CheckedRepo,
    row: CheckCommandEntity,
    othersEnded?: Promise<unknown>,
  ): Promise<CheckResult | null> {
    const inPlace = (ready?: Promise<unknown>) =>
      this.withPlace(
        input,
        checkCores(entryOf(repo, row)),
        (ahead) => this.waiting(input, row, ahead),
        (place, cpuSlice) => this.runInPlace(input, attemptId, repo, row, place, cpuSlice),
        ready,
      );
    const entry = this.browserEntry(repo, row);
    if (!entry) return inPlace();
    // A browser check waits in the line for its repository's other checks and its folder turn, and holds no place meanwhile.
    const folderTurn = this.turns.take(artifactsPath(repo.mount, entry.artifacts));
    try {
      return await inPlace(Promise.all([othersEnded, folderTurn]));
    } finally {
      (await folderTurn)();
    }
  }

  private waiting(input: EnvironmentInput, row: CheckCommandEntity, ahead: number): void {
    this.deps.live?.log({
      key: input.key,
      step: input.step,
      command: row.commandIndex,
      body: `${waitingText(ahead)}\n`,
    });
  }

  private async runInPlace(
    input: EnvironmentInput,
    attemptId: string,
    repo: CheckedRepo,
    row: CheckCommandEntity,
    place: number,
    cpuSlice?: CpuSlice | null,
  ): Promise<CheckResult> {
    const { clock } = this.deps;
    await this.mark(input, row, { status: 'running', startedAt: clock.iso() });
    const name = row.name ?? row.command;
    let outcome: CheckOutcome;
    try {
      outcome = await this.launch(input, attemptId, repo, row, place, cpuSlice);
    } catch (error) {
      await this.mark(input, row, { status: 'failed', endedAt: clock.iso() });
      throw error;
    }
    if (outcome.rendererDown !== undefined) {
      await this.mark(input, row, { status: 'failed', exitCode: outcome.exitCode, endedAt: clock.iso() });
      return { exitCode: outcome.exitCode, tail: outcome.tail, rendererDown: outcome.rendererDown };
    }
    const killedAt = outcome.outOfMemoryBytes;
    const result: CheckResult = {
      exitCode: outcome.exitCode,
      tail: killedAt === undefined ? outcome.tail : `ran out of memory at ${gigabytes(killedAt)} GB`,
      ...(outcome.files ? { files: outcome.files } : {}),
    };
    await this.mark(input, row, {
      status: result.exitCode === 0 ? 'passed' : 'failed',
      exitCode: result.exitCode,
      endedAt: clock.iso(),
    });
    await this.deps.documents.putDocument(
      input.run,
      'checks',
      JSON.stringify({
        repo: repo.prepared.record.repo,
        command: row.command,
        exitCode: result.exitCode,
        tail: result.tail,
      }),
    );
    if (killedAt !== undefined) {
      throw outOfMemoryError(repo.prepared.record.repo, name, killedAt);
    }
    return result;
  }

  /** Launches the command of a row: a browser check with its browser and app, any other as it is. */
  private async launch(
    input: EnvironmentInput,
    attemptId: string,
    repo: CheckedRepo,
    row: CheckCommandEntity,
    place: number,
    cpuSlice?: CpuSlice | null,
  ): Promise<CheckOutcome> {
    const { shell, browser } = this.deps;
    const check = {
      index: row.commandIndex,
      name: row.name ?? row.command,
      file: checkOutputPath(shell().root, input.key, input.step, attemptId, row.commandIndex),
    };
    const once = ({
      services,
      ...launch
    }: Pick<ShellInput, 'network' | 'env'> & Pick<BrowserLaunch, 'services'> = {}) =>
      runOnceMore(
        shell(),
        { ...input, ...launch },
        services ? { ...repo.prepared.launch, services } : repo.prepared.launch,
        row.command,
        repo.mount,
        check,
        place,
        cpuSlice,
      );
    const entry = browser ? browserEntryOf(repo, row) : undefined;
    if (browser && entry) {
      return browser(input, repo, { ...entry, cpuSlice }, once);
    }
    return this.besideServices(input, attemptId, { prepared: repo.prepared, mount: repo.mount, cpuSlice }, (on) =>
      once(on && { network: on.network, services: on.services }),
    );
  }

  private async mark(
    input: EnvironmentInput,
    row: CheckCommandEntity,
    patch: Partial<CheckCommandEntity>,
  ): Promise<void> {
    await this.deps.commands.save(Object.assign(row, patch));
    this.deps.live?.changed({ kind: 'check', key: input.key, step: input.step });
  }
}
