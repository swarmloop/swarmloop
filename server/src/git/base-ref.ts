import { SwarmloopError } from '../core/errors/swarmloop-error';
import { gitRaw } from './git';

const UNSAFE = /[~^:?*[\\\s]/;

type PromptBase = { kind: 'named'; name: string } | { kind: 'default' };

/** One `branch:` line in the prompt, or the default main/master base when the line is absent. */
export function promptBase(prompt: string | null | undefined): PromptBase {
  const found: string[] = [];
  for (const match of (prompt ?? '').matchAll(/^[ \t]*branch:[ \t]*(.*)$/gm)) {
    found.push(match[1] ?? '');
  }
  if (found.length === 0) {
    return { kind: 'default' };
  }
  if (found.length > 1) {
    throw new SwarmloopError('branch is ambiguous');
  }
  const name = namedBranch(found[0] ?? '');
  if (!name) {
    throw new SwarmloopError('branch is invalid');
  }
  return { kind: 'named', name };
}

/** The branch a prompt names as the base, or null for the default branch. The one rule for every base and target. */
export function baseBranch(prompt: string | null | undefined): string | null {
  const base = promptBase(prompt);
  return base.kind === 'named' ? base.name : null;
}

export function originRef(name: string): string {
  return `origin/${name}`;
}

function namedBranch(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || /\s/.test(trimmed)) {
    return null;
  }
  const name = trimmed.startsWith('origin/') ? trimmed.slice('origin/'.length) : trimmed;
  if (name.length === 0 || name.startsWith('-') || name.startsWith('/') || name.includes('..') || name.includes('@{')) {
    return null;
  }
  if (UNSAFE.test(name)) {
    return null;
  }
  return name;
}

/** The ref a branch is compared with: the named origin branch, else origin/main or origin/master. Null when none exists. */
export async function baseRef(cwd: string, named: string | null): Promise<string | null> {
  if (named) {
    return (await hasRef(cwd, originRef(named))) ? originRef(named) : null;
  }
  if (await hasRef(cwd, 'origin/main')) {
    return 'origin/main';
  }
  if (await hasRef(cwd, 'origin/master')) {
    return 'origin/master';
  }
  return null;
}

async function hasRef(cwd: string, ref: string): Promise<boolean> {
  try {
    return (
      (
        await gitRaw(['-C', cwd, 'rev-parse', '--verify', '--quiet', ref], undefined, undefined, { answers: [1] })
      ).trim().length > 0
    );
  } catch {
    return false;
  }
}
