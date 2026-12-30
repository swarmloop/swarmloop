import type { SandboxMount } from '../../core/files/sandbox-mount';
import type { CheckCommandRepository } from '../../history/commands/check-command.repository';
import type { DocumentRepository } from '../../history/documents/document.repository';
import type { CheckCommandEntity } from '../../history/entities';
import type { LiveHub } from '../../live/live.hub';
import { git } from '../../git/git';
import { checkNames } from './check-names';
import { checkRun } from '../project/config';
import type { CheckEntry } from '../image/manifest-types';
import { readPasses, type CommandPass, type VisitStart } from './check-passes';
import type { WaitsFor } from './pipeline-named';
import type { EnvironmentInput, EnvironmentRecord, PreparedEnvironment } from '../project/types';

const CHECKS_SKIPPED = 'checks_skipped';

interface RowDeps {
  documents: Pick<DocumentRepository, 'putDocument' | 'latestBody'>;
  commands: Pick<CheckCommandRepository, 'add'>;
  live?: Pick<LiveHub, 'log'>;
}

function pathsOf(entry: CheckEntry): string[] | undefined {
  return typeof entry === 'string' ? undefined : entry.paths;
}

/** The base tip a run's own change is measured from: the one it stands on, else the commit its environment was frozen at. */
export function checkBase(input: Pick<EnvironmentInput, 'run'>, record: EnvironmentRecord): string | undefined {
  return input.run.baseTips?.[record.repo] ?? record.ref;
}

/**
 * Why a command does not run: its `paths` (git pathspecs) match no change of the run against the base tip it stands on,
 * tracked or untracked. Null when it runs: no paths, forced (see `forcedCommand`), no base, or a change under its `paths`.
 */
export async function untouchedPaths(
  mount: SandboxMount,
  entry: CheckEntry,
  forced: boolean,
  base: string | undefined,
): Promise<string | null> {
  const paths = pathsOf(entry);
  if (!paths || forced || !base) {
    return null;
  }
  const at = ['-C', mount.hostPath];
  const changed =
    (await git([...at, 'diff', '--name-only', base, '--', ...paths])).trim() ||
    (await git([...at, 'ls-files', '--others', '--exclude-standard', '--', ...paths])).trim();
  return changed ? null : `no change under ${paths.join(', ')}`;
}

function isBrowserCheck(entry: CheckEntry): boolean {
  return typeof entry === 'object' && entry.browser === true;
}

/**
 * A browser check passes on the same files only with the `screens` its pass saw: a pass stored without them never counts.
 * Any other command is not compared by screens.
 */
function sameScreens(entry: CheckEntry, pass: CommandPass, start: VisitStart): boolean {
  if (!isBrowserCheck(entry)) {
    return true;
  }
  return pass.screens !== undefined && JSON.stringify(pass.screens) === JSON.stringify(start.screens);
}

/**
 * Why a command does not run: it passed earlier in this run on files that are the same. Every part of that must hold:
 * the same generation, image, command, setup, hosts and services (their config and the compose file's object), and for a
 * browser check the same screens (see `sameScreens`), not forced (a pass stored without `services` never counts, so its
 * command runs), and then, for a command with `paths`, no difference between the tree it passed on and the tree this visit
 * starts on under its `paths`; for a command without `paths`, which covers the whole tree, the very same tree. Null when it
 * runs, also when any part cannot be read.
 */
async function passedOnSameFiles(args: {
  input: EnvironmentInput;
  mount: SandboxMount;
  record: EnvironmentRecord;
  entry: CheckEntry;
  forced: boolean;
  start: VisitStart | null;
  pass: CommandPass | undefined;
}): Promise<string | null> {
  const { input, mount, record, entry, forced, start, pass } = args;
  if (forced || !start || !pass) {
    return null;
  }
  const same =
    pass.generation === input.run.generation &&
    pass.imageId === start.imageId &&
    JSON.stringify(pass.check) === JSON.stringify(entry) &&
    pass.setup === record.setup?.command &&
    JSON.stringify(pass.hosts) === JSON.stringify(record.config.hosts) &&
    pass.services !== undefined &&
    JSON.stringify(pass.services) === JSON.stringify(start.services) &&
    sameScreens(entry, pass, start);
  if (!same) {
    return null;
  }
  const paths = pathsOf(entry);
  if (!paths) {
    return pass.tree === start.tree ? `passed on these files at ${pass.at}` : null;
  }
  try {
    const under = await git(['-C', mount.hostPath, 'diff', '--name-only', pass.tree, start.tree, '--', ...paths]);
    return under ? null : `passed on these files at ${pass.at}`;
  } catch {
    return null;
  }
}

/**
 * A browser check keeps the files of its state screenshots in the attempt of the visit that runs it, so while the run has
 * state looks it runs on every visit: no skip of any kind applies to it.
 */
function keepsStateFiles(input: Pick<EnvironmentInput, 'stateLooks'>, entry: CheckEntry): boolean {
  return input.stateLooks === true && isBrowserCheck(entry);
}

/**
 * Whether a command runs whatever its paths and the skips say: a browser check that keeps state files (see
 * `keepsStateFiles`), or a command a failed pipeline named that has not passed in the run since (`waits`).
 */
export function forcedCommand(input: EnvironmentInput, waits: WaitsFor, repo: string, entry: CheckEntry): boolean {
  return keepsStateFiles(input, entry) || waits(repo, checkRun(entry));
}

/**
 * The rows of one repository's commands, one per entry at `offset + position`. `skipped` marks every row skipped (the
 * fingerprint skip). Otherwise a command is skipped too when its paths the run's own change does not touch (measured
 * from the base tip the run stands on), or when it passed earlier on the same files under its paths (a command without
 * paths: on the very same tree), with its reason in a `checks` document and the live log. A forced command is never
 * skipped (see `forcedCommand`). Those names, and the reasons of the second kind, are stored for the pipeline step.
 * Returns the rows that run and how many commands the paths skipped.
 */
export async function addCheckRows(
  deps: RowDeps,
  args: {
    input: EnvironmentInput;
    mount: SandboxMount;
    prepared: PreparedEnvironment;
    waits: WaitsFor;
    skipped: boolean;
    offset: number;
    /** What this visit starts on, null when it cannot be read: no command is then skipped for having passed. */
    start: VisitStart | null;
  },
): Promise<{ rows: CheckCommandEntity[]; byPaths: number }> {
  const { input, mount, prepared, waits, skipped, offset, start } = args;
  const { record } = prepared;
  const base = checkBase(input, record);
  const entries = record.config.checks;
  const names = checkNames(entries);
  const rows: CheckCommandEntity[] = [];
  const skippedNames: string[] = [];
  const passed: Record<string, string> = {};
  const passes = skipped || !start ? {} : await readPasses(deps.documents, input.key, record.repo);
  for (const [at, entry] of entries.entries()) {
    const command = checkRun(entry);
    const forced = forcedCommand(input, waits, record.repo, entry);
    const frozen = skipped ? null : await untouchedPaths(mount, entry, forced, base);
    const same =
      skipped || frozen
        ? null
        : await passedOnSameFiles({ input, mount, record, entry, forced, start, pass: passes[command] });
    const reason = frozen ?? same;
    if (same) {
      passed[names[at]] = same;
    }
    const row = await deps.commands.add({
      runId: input.run.id,
      attemptId: input.run.activeAttempt ?? '',
      repo: record.repo,
      command,
      name: names[at],
      commandIndex: offset + at,
      ...(skipped || reason ? { status: 'skipped', skipped: 1, exitCode: 0 } : {}),
    });
    if (reason) {
      skippedNames.push(names[at]);
      const body = JSON.stringify({
        repo: record.repo,
        command,
        name: names[at],
        skipped: true,
        exitCode: 0,
        tail: reason,
      });
      await deps.documents.putDocument(input.run, 'checks', body);
      deps.live?.log({ key: input.key, step: input.step, body: `${names[at]}: ${reason}\n` });
    } else if (!skipped) {
      rows.push(row);
    }
  }
  // Written on every visit that judges its commands, so a later visit that ran a command replaces an older skip.
  if (!skipped) {
    await deps.documents.putDocument(
      input.run,
      `${CHECKS_SKIPPED}:${record.repo}`,
      JSON.stringify({ names: skippedNames, ...(Object.keys(passed).length > 0 ? { passed } : {}) }),
    );
  }
  return { rows, byPaths: skippedNames.length };
}
