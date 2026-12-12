import type { SandboxMount } from '../../core/files/sandbox-mount';
import type { CheckCommandRepository } from '../../history/commands/check-command.repository';
import type { DocumentRepository } from '../../history/documents/document.repository';
import type { CheckCommandEntity } from '../../history/entities';
import type { LiveHub } from '../../live/live.hub';
import { git } from '../../git/git';
import { checkNames } from './check-names';
import { checkRun } from '../project/config';
import type { CheckEntry, EnvironmentConfig } from '../image/manifest-types';
import { readPasses, type CommandPass, type VisitStart } from './check-passes';
import type { EnvironmentInput, EnvironmentRecord, FailedCommand, PreparedEnvironment } from '../project/types';

const CHECKS_SKIPPED = 'checks_skipped';

interface RowDeps {
  documents: Pick<DocumentRepository, 'putDocument' | 'latestBody'>;
  commands: Pick<CheckCommandRepository, 'add'>;
  live?: Pick<LiveHub, 'log'>;
}

function pathsOf(entry: CheckEntry): string[] | undefined {
  return typeof entry === 'string' ? undefined : entry.paths;
}

/**
 * The pathspec that leaves out every `paths` list and every `docs` entry: what it selects lies outside all of them. A
 * `docs` file is read by no command unless its own `paths` name it, so a change there is not outside the lists.
 */
function outsideLists({ checks, docs = [] }: Pick<EnvironmentConfig, 'checks' | 'docs'>): string[] {
  return [
    '.',
    ...checks.flatMap((entry) => (pathsOf(entry) ?? []).map((path) => `:(exclude)${path}`)),
    ...docs.map((path) => `:(exclude)${path}`),
  ];
}

/**
 * True when a change lies outside every `paths` list and every `docs` entry: a file nothing names may be read by any
 * command, so no path skip applies. `diff` is what `git diff --name-only` compares; `untracked` adds the files git does
 * not track yet.
 */
async function changedOutsideLists(
  mount: SandboxMount,
  config: Pick<EnvironmentConfig, 'checks' | 'docs'>,
  diff: string[],
  untracked: boolean,
): Promise<boolean> {
  const at = ['-C', mount.hostPath];
  const spec = outsideLists(config);
  return Boolean(
    (await git([...at, 'diff', '--name-only', ...diff, '--', ...spec])) ||
    (untracked && (await git([...at, 'ls-files', '--others', '--exclude-standard', '--', ...spec]))),
  );
}

/**
 * Why a command does not run: its `paths` (git pathspecs) match no change of the run against the base tip it stands on,
 * tracked or untracked, and no change lies outside every list (a change under `docs` is not outside). Null when it runs:
 * no paths, named by the last return, no base, or a change outside the lists.
 */
async function untouchedPaths(
  mount: SandboxMount,
  record: EnvironmentRecord,
  entry: CheckEntry,
  named: boolean,
  base: string | undefined,
): Promise<string | null> {
  const paths = pathsOf(entry);
  if (!paths || named || !base) {
    return null;
  }
  const at = ['-C', mount.hostPath];
  const changed =
    (await git([...at, 'diff', '--name-only', base, '--', ...paths])).trim() ||
    (await git([...at, 'ls-files', '--others', '--exclude-standard', '--', ...paths])).trim();
  return changed || (await changedOutsideLists(mount, record.config, [base], true))
    ? null
    : `no change under ${paths.join(', ')}`;
}

/**
 * Why a command does not run: it passed earlier in this run on files that are the same. Every part of that must hold:
 * the same generation, image, command, setup and hosts, not named by the last return, and then, for a command with
 * `paths`, no difference between the tree it passed on and the tree this visit starts on under its `paths` or outside
 * every list; for a command without `paths`, which covers the whole tree, the very same tree. Null when it runs, also
 * when any part cannot be read.
 */
async function passedOnSameFiles(args: {
  input: EnvironmentInput;
  mount: SandboxMount;
  record: EnvironmentRecord;
  entry: CheckEntry;
  named: boolean;
  start: VisitStart | null;
  pass: CommandPass | undefined;
}): Promise<string | null> {
  const { input, mount, record, entry, named, start, pass } = args;
  if (named || !start || !pass) {
    return null;
  }
  const same =
    pass.generation === input.run.generation &&
    pass.imageId === start.imageId &&
    JSON.stringify(pass.check) === JSON.stringify(entry) &&
    pass.setup === record.setup?.command &&
    JSON.stringify(pass.hosts) === JSON.stringify(record.config.hosts);
  if (!same) {
    return null;
  }
  const paths = pathsOf(entry);
  if (!paths) {
    return pass.tree === start.tree ? `passed on these files at ${pass.at}` : null;
  }
  try {
    const diff = [pass.tree, start.tree];
    const under = await git(['-C', mount.hostPath, 'diff', '--name-only', ...diff, '--', ...paths]);
    return under || (await changedOutsideLists(mount, record.config, diff, false))
      ? null
      : `passed on these files at ${pass.at}`;
  } catch {
    return null;
  }
}

/**
 * The rows of one repository's commands, one per entry at `offset + position`. `skipped` marks every row skipped (the
 * fingerprint skip). Otherwise a command is skipped too when its paths the run's own change does not touch (measured
 * from the base tip the run stands on), or when it passed earlier on the same files under its paths (a command without
 * paths: on the very same tree), with its reason in a `checks` document and the live log. Those names, and the reasons
 * of the second kind, are stored for the pipeline step. Returns the rows that run and how many commands
 * the paths skipped.
 */
export async function addCheckRows(
  deps: RowDeps,
  args: {
    input: EnvironmentInput;
    mount: SandboxMount;
    prepared: PreparedEnvironment;
    named: FailedCommand[];
    skipped: boolean;
    offset: number;
    /** What this visit starts on, null when it cannot be read: no command is then skipped for having passed. */
    start: VisitStart | null;
  },
): Promise<{ rows: CheckCommandEntity[]; byPaths: number }> {
  const { input, mount, prepared, named, skipped, offset, start } = args;
  const { record } = prepared;
  // The run's own change is measured from the base tip it stands on, not from where its environment was frozen: that
  // commit is older after a base move, and the diff from it would hold what the base gained.
  const base = input.run.baseTips?.[record.repo] ?? record.ref;
  const entries = record.config.checks;
  const names = checkNames(entries);
  const rows: CheckCommandEntity[] = [];
  const skippedNames: string[] = [];
  const passed: Record<string, string> = {};
  const passes = skipped || !start ? {} : await readPasses(deps.documents, input.key, record.repo);
  for (const [at, entry] of entries.entries()) {
    const command = checkRun(entry);
    const last = named.some((item) => item.repo === record.repo && item.command === command);
    const frozen = skipped ? null : await untouchedPaths(mount, record, entry, last, base);
    const same =
      skipped || frozen
        ? null
        : await passedOnSameFiles({ input, mount, record, entry, named: last, start, pass: passes[command] });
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
