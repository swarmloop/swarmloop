import type { AppConfig } from '../../config/env/env';
import type { Clock } from '../../core/clock';
import { checkOutputPath } from '../../core/output/check-output';
import { STOP_NOTE } from '../../contract/states/run-state';
import { SwarmloopError } from '../../core/errors/swarmloop-error';
import type { CheckCommandRepository } from '../../history/commands/check-command.repository';
import type { DocumentRepository } from '../../history/documents/document.repository';
import type { CheckCommandEntity } from '../../history/entities';
import type { LiveHub } from '../../live/live.hub';
import type { KeptNeedsRepository } from '../../history/stats/kept-needs.repository';
import type { CheckNetworks } from '../../sandbox/containers/check-network';
import type { CheckedRepo, CheckOutcome, EnvironmentInput } from '../project/types';
import type { ProjectServices } from '../services/with-services';
import { besideServices } from './beside-services';
import { checkNeed } from './places/check-need';
import { CheckPlaces, type CheckPlacesDeps } from './places/check-places';
import type { CpuSlice } from '../../sandbox/launch/types';
import { checkCores, checkRun } from '../project/config';
import type { CheckEntry } from '../image/manifest-types';
import { runShell, type ShellDeps } from '../project/run-shell';
import type { ShellInput } from '../project/shell-launch';
import type { BrowserEntry, BrowserLaunch, BrowserRunner } from './browser/check-run';
import { ArtifactTurns } from './browser/folder-turns';
import { artifactsPath, keepArtifacts, keptFolderOf } from './browser/keep-artifacts';

const GB = 1024 ** 3;

interface CheckPoolDeps extends CheckPlacesDeps {
  /** Where a check's kept folder goes: into the run. */
  config: AppConfig;
  clock: Clock;
  documents: Pick<DocumentRepository, 'putDocument'>;
  commands: Pick<CheckCommandRepository, 'save'>;
  live?: Pick<LiveHub, 'changed' | 'log'>;
  shell: () => ShellDeps;
  /** Runs a browser check with the browser and the app it needs. Without it a browser check runs as any check. */
  browser?: BrowserRunner;
  /** Starts the project's services beside a check command that has them. Without it, or without `networks`, a check runs as any check. */
  services?: Pick<ProjectServices, 'withServices'>;
  /** The check network a command with services joins. */
  networks?: Pick<CheckNetworks, 'withNetwork'>;
  /** The kept needs of the check commands and their services, which a command's place asks the room for. */
  needs?: Pick<KeptNeedsRepository, 'need'>;
}

/** The place a command runs in: its number, its cores and the id of its start in the room, which its containers join. */
interface PlaceAt {
  place: number;
  cpuSlice: CpuSlice | null | undefined;
  start: string;
}

/** The entry of the project's config that a row runs. */
export function entryOf(repo: CheckedRepo, row: CheckCommandEntity): CheckEntry | undefined {
  return repo.prepared.record.config.checks.find((item) => checkRun(item) === row.command);
}

/** The browser entry of a row, or undefined for a check without `browser`. */
function browserEntryOf(repo: CheckedRepo, row: CheckCommandEntity): BrowserEntry | undefined {
  const entry = entryOf(repo, row);
  return typeof entry === 'object' && entry.browser === true
    ? { row, artifacts: entry.artifacts, check: entry }
    : undefined;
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
  input: EnvironmentInput & Pick<ShellInput, 'start' | 'checkName'>,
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
  private readonly places: CheckPlaces;
  /** Checks that write to one artifacts folder take turns, so one never keeps or removes the files of another. */
  private readonly turns = new ArtifactTurns();

  constructor(private readonly deps: CheckPoolDeps) {
    this.places = new CheckPlaces(deps);
  }

  /** Waits for the folder turns taken; a turn taken after it is refused. */
  close(): Promise<void> {
    return this.turns.close();
  }

  /** Takes the waiting commands of a run out of the line, so they never start. See CheckPlaces. */
  stopWaiting(key: string): void {
    this.places.stopWaiting(key);
  }

  /** Runs `fn` in a place of the line, null when a Stop took the command out of it. See CheckPlaces. */
  withPlace<T>(
    input: EnvironmentInput,
    need: Parameters<CheckPlaces['withPlace']>[1],
    onWait: (text: string) => void,
    fn: (place: number, cpuSlice: CpuSlice | null | undefined, start: string) => Promise<T>,
    ready?: Promise<unknown>,
  ): Promise<T | null> {
    return this.places.withPlace(input, need, onWait, fn, ready);
  }

  /**
   * Runs the commands of every repository in the one line of places of the whole server: each check on the cores it names, at most CHECKS_PARALLEL. The
   * line serves the oldest run first, so every checks step of a run keeps its place, a step that runs again too. A repository's browser checks are in the
   * line from the start, right behind its other checks, and start once those have ended, because their serve command builds in the worktree those checks
   * use. Waits for all of them, then throws the first error, or ChecksStopped when a Stop took a command out of the line.
   */
  async runAll(input: EnvironmentInput, attemptId: string, repos: CheckedRepo[]): Promise<void> {
    const errors: unknown[] = [];
    this.deps.live?.changed({ kind: 'check', key: input.key, step: input.step, round: attemptId });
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
  ): Promise<CheckOutcome | null> {
    const need = checkCores(entryOf(repo, row));
    // The row is marked as it enters the line. The write does not hold its place in the line up, and the row's next write waits for it.
    const queued = this.keep(row, {
      queuedAt: this.deps.clock.iso(),
      cores: need.command,
      browserCores: need.browser,
    });
    void queued.catch(() => undefined);
    try {
      return await this.inLine(input, attemptId, repo, row, need, queued, othersEnded);
    } finally {
      await queued;
    }
  }

  private async inLine(
    input: EnvironmentInput,
    attemptId: string,
    repo: CheckedRepo,
    row: CheckCommandEntity,
    need: ReturnType<typeof checkCores>,
    queued: Promise<void>,
    othersEnded?: Promise<unknown>,
  ): Promise<CheckOutcome | null> {
    const memory = checkNeed(this.deps.needs, repo, { name: row.name ?? row.command, entry: entryOf(repo, row) });
    const inPlace = (ready?: Promise<unknown>) =>
      this.withPlace(
        input,
        { ...need, commandIndex: row.commandIndex, memory },
        (text) => this.waiting(input, row, text),
        async (place, cpuSlice, start) => {
          await queued;
          return this.runInPlace(input, attemptId, repo, row, { place, cpuSlice, start });
        },
        ready,
      );
    const folder = keptFolderOf(entryOf(repo, row));
    if (folder === undefined) return inPlace();
    // A check that keeps a folder waits in the line for its turn on it, and a browser check also for its repository's other checks. It holds no place meanwhile.
    const folderTurn = this.turns.take(artifactsPath(repo.mount, folder));
    const ready = Promise.all([this.browserEntry(repo, row) ? othersEnded : undefined, folderTurn]);
    void ready.catch(() => undefined);
    try {
      return await inPlace(ready);
    } finally {
      await folderTurn.then(
        (end) => end(),
        () => undefined,
      );
    }
  }

  private waiting(input: EnvironmentInput, row: CheckCommandEntity, text: string): void {
    this.deps.live?.log({ key: input.key, step: input.step, command: row.commandIndex, body: `${text}\n` });
  }

  private async runInPlace(
    input: EnvironmentInput,
    attemptId: string,
    repo: CheckedRepo,
    row: CheckCommandEntity,
    at: PlaceAt,
  ): Promise<CheckOutcome> {
    const { clock } = this.deps;
    await this.mark(input, row, { status: 'running', startedAt: clock.iso() });
    const name = row.name ?? row.command;
    let outcome: CheckOutcome;
    try {
      outcome = await this.launch(input, attemptId, repo, row, at);
    } catch (error) {
      await this.mark(input, row, { status: 'failed', endedAt: clock.iso() });
      throw error;
    }
    if (outcome.rendererDown !== undefined) {
      await this.mark(input, row, { status: 'failed', exitCode: outcome.exitCode, endedAt: clock.iso() });
      return { exitCode: outcome.exitCode, tail: outcome.tail, rendererDown: outcome.rendererDown };
    }
    const killedAt = outcome.outOfMemoryBytes;
    const result: CheckOutcome = {
      exitCode: outcome.exitCode,
      tail: killedAt === undefined ? outcome.tail : `ran out of memory at ${gigabytes(killedAt)} GB`,
      ...(outcome.files ? { files: outcome.files } : {}),
      ...(outcome.servicesFailed === undefined ? {} : { servicesFailed: outcome.servicesFailed }),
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

  /**
   * Launches the command of a row: a browser check with its browser and app, any other as it is. Then keeps the check's
   * folder, also when the command throws, and names its files on the outcome.
   */
  private async launch(
    input: EnvironmentInput,
    attemptId: string,
    repo: CheckedRepo,
    row: CheckCommandEntity,
    at: PlaceAt,
  ): Promise<CheckOutcome> {
    const { shell, browser } = this.deps;
    const { place, cpuSlice, start } = at;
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
        { ...input, ...launch, start },
        services ? { ...repo.prepared.launch, services } : repo.prepared.launch,
        row.command,
        repo.mount,
        check,
        place,
        cpuSlice,
      );
    const entry = browser ? browserEntryOf(repo, row) : undefined;
    const keep = async (): Promise<string> => {
      const folder = keptFolderOf(entryOf(repo, row));
      if (folder === undefined) return '';
      const at = {
        attempt: input.attempt ?? 1,
        repo: repo.prepared.record.repo,
        index: row.commandIndex,
        command: row.command,
      };
      return (await keepArtifacts(this.deps.config, input.key, repo.mount, folder, at)).block;
    };
    let outcome: CheckOutcome;
    try {
      outcome = await (browser && entry
        ? browser(input, repo, { ...entry, place, cpuSlice, start }, once)
        : besideServices(
            this.deps,
            input,
            attemptId,
            { prepared: repo.prepared, mount: repo.mount, cpuSlice, start, entry: entryOf(repo, row) },
            (on) => once(on && { network: on.network, services: on.services }),
          ));
    } catch (error) {
      await keep().catch(() => undefined);
      throw error;
    }
    const block = await keep();
    return block ? { ...outcome, files: block } : outcome;
  }

  /** Writes a row's figures. The row changes at once, so the write may run while the row waits in the line. */
  private async keep(row: CheckCommandEntity, patch: Partial<CheckCommandEntity>): Promise<void> {
    await this.deps.commands.save(Object.assign(row, patch));
  }

  private async mark(
    input: EnvironmentInput,
    row: CheckCommandEntity,
    patch: Partial<CheckCommandEntity>,
  ): Promise<void> {
    await this.keep(row, patch);
    this.deps.live?.changed({ kind: 'check', key: input.key, step: input.step, round: row.attemptId });
  }
}
