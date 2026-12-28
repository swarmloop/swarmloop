import { existsSync } from 'fs';
import { join } from 'path';
import { committedFiles, committedRegularFile, unrecordedRead } from '../../environment/image/committed-file';
import type { GitSection } from '../../environment/image/manifest-types';
import { fromSwarmloop, SWARMLOOP_FILE } from '../../environment/project/config';
import { inForce, type LearnedRules } from './learned-rules';

/** Conventional Commits, the format that commitlint and commitizen enforce. */
const CONVENTIONAL = '{type}[({scope})]: {subject}';

/** The files of the two tools that name Conventional Commits. Nothing else is read as a sign of a format. */
const COMMITLINT_FILES = [
  ...['', '.json', '.yaml', '.yml', '.js', '.cjs', '.mjs', '.ts', '.cts'].map((end) => `.commitlintrc${end}`),
  ...['js', 'cjs', 'mjs', 'ts', 'cts'].map((end) => `commitlint.config.${end}`),
];
const COMMITIZEN_FILES = ['.czrc', '.cz.json', '.cz.yaml', '.cz.yml', 'cz.config.js', 'cz.config.cjs'];

/** The format of each name of a repository; a null is the built-in format. */
export interface GitFormat {
  branch: string | null;
  commit: string | null;
  title: string | null;
  /** The branch merge requests aim at, or null when the manifest names none. */
  target: string | null;
}

/** The `git` section of a manifest text; no text is no section. */
function sectionOf(text: string | null): GitSection {
  return text === null ? {} : (fromSwarmloop(text).git ?? {});
}

/**
 * The `git` section a repository's HEAD commits. When HEAD's manifest does not parse, the one at the run's base commit
 * is read instead; when that one does not parse either, the error of HEAD is thrown.
 */
export async function readCommittedRules(tree: string, base: string | null): Promise<GitSection> {
  const head = await committedRegularFile(tree, SWARMLOOP_FILE, 'HEAD');
  try {
    return sectionOf(head);
  } catch (error) {
    if (base === null) {
      throw error;
    }
    try {
      return sectionOf(await committedRegularFile(tree, SWARMLOOP_FILE, base));
    } catch {
      throw error;
    }
  }
}

async function hasToolKeyInPackage(tree: string): Promise<boolean> {
  const text = await committedRegularFile(tree, 'package.json', 'HEAD');
  if (text === null) {
    return false;
  }
  try {
    const manifest = JSON.parse(text) as { commitlint?: unknown; config?: { commitizen?: unknown } };
    return manifest.commitlint !== undefined || manifest.config?.commitizen !== undefined;
  } catch {
    return false;
  }
}

async function hasConventionalTool(tree: string): Promise<boolean> {
  const files = await committedFiles(tree, [...COMMITLINT_FILES, ...COMMITIZEN_FILES], 'HEAD', unrecordedRead);
  return files.size > 0 || (await hasToolKeyInPackage(tree));
}

/**
 * The `git` section in force for a repository: the rules its HEAD commits, with the learned rules in force for `repo` laid
 * over them. Null for a tree that is not a repository. Nothing is read from the worktree's files.
 */
export async function readGitSection(
  tree: string,
  base: string | null,
  learned: LearnedRules[],
  repo: string,
): Promise<GitSection | null> {
  if (!existsSync(join(tree, '.git'))) {
    return null;
  }
  return inForce(await readCommittedRules(tree, base), learned, repo);
}

/**
 * The format of a repository, strongest first, key by key: the rules its HEAD commits with the learned rules in force for
 * `repo`, then the tools' own config, then the built-in one. A tree that is not a repository has the built-in format.
 */
export async function readGitFormat(
  tree: string,
  base: string | null,
  learned: LearnedRules[],
  repo: string,
): Promise<GitFormat> {
  const manifest = await readGitSection(tree, base, learned, repo);
  if (manifest === null) {
    return { branch: null, commit: null, title: null, target: null };
  }
  // The tools are read only when a name the manifest leaves open needs them.
  const open = manifest.commit === undefined || manifest.title === undefined;
  const conventional = open && (await hasConventionalTool(tree)) ? CONVENTIONAL : null;
  return {
    branch: manifest.branch ?? null,
    commit: manifest.commit ?? conventional,
    title: manifest.title ?? conventional,
    target: manifest.target ?? null,
  };
}
