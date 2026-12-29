import { existsSync } from 'fs';
import { lstat, readFile, writeFile } from 'fs/promises';
import { basename, join } from 'path';
import { Injectable } from '@nestjs/common';
import type { SandboxMount } from '../../../core/files/sandbox-mount';
import { SwarmloopError } from '../../../core/errors/swarmloop-error';
import { KeyedQueue } from '../../../core/runtime/concurrency/keyed-queue';
import {
  fromSwarmloop,
  readEnvironmentConfig,
  SWARMLOOP_FILE,
  SwarmloopJsonError,
} from '../../../environment/project/config';
import type { GitSection } from '../../../environment/image/manifest-types';
import type { GitRules } from '../../../agent-result/definitions/implementation/git-change';
import { readCommittedRules } from '../../../git/naming/git-format';
import { inForce, type LearnedRules } from '../../../git/naming/learned-rules';

/** What a write leaves: the lines for a person to add, and the rules the run learned (null when it learned none). */
interface RulesWrite {
  note: string;
  learned: LearnedRules | null;
}

/** What a write did to one repository: its note, and its committed section when its file takes the rules. */
interface Outcome {
  repo: string;
  note: string;
  was: GitSection | null;
}

/** The only writer of learned git rules: it puts them into the `git` section of each repository's `.swarmloop.json`. */
@Injectable()
export class GitRulesWriter {
  /** The writes to one file, one after another. */
  private readonly queue = new KeyedQueue({ owner: 'GitRulesWriter' });

  /** The queued writes end before the server stops, and a later write is refused. */
  async onModuleDestroy(): Promise<void> {
    await this.queue.close();
  }

  /**
   * Writes the new rules into every repository's `.swarmloop.json`, and the learned rules still in force on a key the file
   * holds as its commit does, so the next commit holds them. A repository with only a devcontainer gets no file: the note
   * says which lines to add there. A file that does
   * not parse is left as it is, and a committed manifest that does not parse at HEAD or at the run's base skips its
   * repository; the checks report both. The record holds the new rules and the committed section of each repository that
   * takes them; it is null when there are no new rules.
   */
  async write(
    mounts: SandboxMount[],
    rules: GitRules | undefined,
    learned: LearnedRules[],
    bases: Record<string, string> | null,
  ): Promise<RulesWrite> {
    const named = Object.entries(rules ?? {}) as [string, string | undefined][];
    const taken = Object.fromEntries(named.filter(([, template]) => template?.trim())) as GitSection;
    if (Object.keys(taken).length === 0 && learned.length === 0) {
      return { note: '', learned: null };
    }
    const outcomes = await Promise.all(mounts.map((mount) => this.writeOne(mount, taken, learned, bases)));
    const was = Object.fromEntries(
      outcomes.flatMap((item): [string, GitSection][] => (item.was ? [[item.repo, item.was]] : [])),
    );
    return {
      note: outcomes
        .map((item) => item.note)
        .filter(Boolean)
        .join('\n\n'),
      learned: Object.keys(taken).length > 0 ? { rules: taken, was } : null,
    };
  }

  /** Whether the worktree's `.swarmloop.json` is a file that parses and validates. Only such a file is staged, so no conflict marker is committed. */
  async parses(hostPath: string): Promise<boolean> {
    return (await validManifest(join(hostPath, SWARMLOOP_FILE))) !== null;
  }

  /**
   * The git keys a person put into each repository's `.swarmloop.json` and did not commit: those that differ from both the
   * committed value and the value in force. One record per repository, so a value of one repository never reaches another;
   * none when no key differs, and a file that does not parse gives none.
   */
  async adopt(
    mounts: SandboxMount[],
    learned: LearnedRules[],
    bases: Record<string, string> | null,
  ): Promise<LearnedRules[]> {
    const records: LearnedRules[] = [];
    for (const mount of mounts) {
      const record = await adoptOne(mount, learned, bases);
      if (record) {
        records.push(record);
      }
    }
    return records;
  }

  private async writeOne(
    mount: SandboxMount,
    rules: GitSection,
    learned: LearnedRules[],
    bases: Record<string, string> | null,
  ): Promise<Outcome> {
    const repo = basename(mount.hostPath);
    const file = join(mount.hostPath, SWARMLOOP_FILE);
    await refuseLink(file);
    if (!existsSync(file) && (await declaresEnvironment(mount.hostPath))) {
      return { repo, note: Object.keys(rules).length > 0 ? noteFor(mount, rules) : '', was: null };
    }
    const committed = await committedOrNull(mount.hostPath, bases?.[repo] ?? null);
    if (!committed) {
      return { repo, note: '', was: null };
    }
    const forced = inForce(committed, learned, repo);
    await this.queue.run(file, () => merge(file, committed, forced, rules));
    return { repo, note: '', was: committed };
  }
}

/** The record of one repository's keys a person changed and did not commit, or null when none differ. */
async function adoptOne(
  mount: SandboxMount,
  learned: LearnedRules[],
  bases: Record<string, string> | null,
): Promise<LearnedRules | null> {
  const repo = basename(mount.hostPath);
  const manifest = await validManifest(join(mount.hostPath, SWARMLOOP_FILE));
  const committed = manifest ? await committedOrNull(mount.hostPath, bases?.[repo] ?? null) : null;
  if (!manifest || !committed) {
    return null;
  }
  const current = inForce(committed, learned, repo);
  const rules: GitSection = {};
  for (const [key, value] of Object.entries(gitOf(manifest)) as [keyof GitSection, string | undefined][]) {
    if (value !== committed[key] && value !== current[key]) {
      rules[key] = value;
    }
  }
  return Object.keys(rules).length > 0 ? { rules, was: { [repo]: committed } } : null;
}

/** The `git` section a manifest holds, empty when it has none. */
function gitOf(manifest: Record<string, unknown>): GitSection {
  return manifest.git && typeof manifest.git === 'object' ? manifest.git : {};
}

/** The committed section of a repository, or null when its manifest does not parse at HEAD or at the base. */
async function committedOrNull(hostPath: string, base: string | null): Promise<GitSection | null> {
  try {
    return await readCommittedRules(hostPath, base);
  } catch (error) {
    if (error instanceof SwarmloopJsonError) {
      return null;
    }
    throw error;
  }
}

/** The agent owns the worktree: a link in place of the file would send the write outside it, so none is followed. */
async function refuseLink(file: string): Promise<void> {
  const found = await lstat(file).catch(() => null);
  if (found?.isSymbolicLink()) {
    throw new SwarmloopError(`${basename(file)} is a symbolic link, so the git rules cannot be added to it`);
  }
}

/** The manifest object of a text, or null when the text is not JSON or is not an object. */
function objectOf(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** The manifest object of a file, or null when the file is missing, does not parse or is not an object. */
async function readManifest(file: string): Promise<Record<string, unknown> | null> {
  try {
    return objectOf(await readFile(file, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * The manifest object of a worktree file that is a regular file and parses and validates as a manifest, or null. A link is
 * never followed, and a `git` value that the schema refuses is never taken.
 */
async function validManifest(file: string): Promise<Record<string, unknown> | null> {
  const found = await lstat(file).catch(() => null);
  if (!found?.isFile()) {
    return null;
  }
  const text = await readFile(file, 'utf8');
  try {
    fromSwarmloop(text);
  } catch {
    return null;
  }
  return objectOf(text);
}

/** Whether the checkout has an environment of its own, or a devcontainer; a manifest that does not parse at HEAD is not one. */
async function declaresEnvironment(hostPath: string): Promise<boolean> {
  try {
    return (await readEnvironmentConfig(hostPath)) !== null;
  } catch (error) {
    if (error instanceof SwarmloopJsonError) {
      return false;
    }
    throw error;
  }
}

/**
 * The learned values still in force that the file should carry: those of a key the commit holds, which the file still holds
 * as the commit does. A key the file has changed or removed keeps its value, and a key the commit does not hold is written by
 * the rules of the visit that learned it, not again, so a removal of it is not undone.
 */
function stillInForce(committed: GitSection, forced: GitSection, git: GitSection): GitSection {
  const carried: GitSection = {};
  for (const key of Object.keys(forced) as (keyof GitSection)[]) {
    if (committed[key] !== undefined && forced[key] !== committed[key] && git[key] === committed[key]) {
      carried[key] = forced[key];
    }
  }
  return carried;
}

/**
 * Sets the new rules and the learned values still in force in the file's `git` section, when they change it. The other keys
 * of the file are kept as they are, and a file that does not parse is left as it is.
 */
async function merge(file: string, committed: GitSection, forced: GitSection, rules: GitSection): Promise<void> {
  const manifest = existsSync(file) ? await readManifest(file) : { version: 1 };
  if (!manifest) {
    return;
  }
  const git = gitOf(manifest);
  const set = { ...stillInForce(committed, forced, git), ...rules };
  if (Object.entries(set).every(([key, value]) => git[key as keyof GitSection] === value)) {
    return;
  }
  await writeFile(file, `${JSON.stringify({ ...manifest, git: { ...git, ...set } }, null, 2)}\n`);
}

function noteFor(mount: SandboxMount, rules: GitSection): string {
  const where = mount.containerPath === '/work' ? '' : ` of ${basename(mount.containerPath)}`;
  const lines = Object.entries(rules).map(
    ([name, template]) => `    ${JSON.stringify(name)}: ${JSON.stringify(template)}`,
  );
  return `Add to the "git" section of ${SWARMLOOP_FILE}${where}:\n${lines.join(',\n')}`;
}
