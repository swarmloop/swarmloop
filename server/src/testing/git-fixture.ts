import { execFileSync } from 'child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'fs';
import { rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join, sep } from 'path';
import { rawEnv } from '../config/env/process-env';

/** The one file of the shared test helpers that runs git: it owns the real git calls of test setup. */
export function gitOutput(cwd: string, args: string[]): string {
  // The env is passed on as the spec sees it: Jest's `process.env` is a copy that child processes do not read.
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: rawEnv() });
}

export function git(cwd: string, args: string[]): string {
  return gitOutput(cwd, args).trim();
}

/** A named pipe at `path`: a file a read would wait on forever. */
export function makeFifo(path: string): void {
  execFileSync('mkfifo', [path]);
}

/** What a template's commits are made in: a new clone of `name` on `branch`, with an empty bare origin already added. */
interface TemplateRepo {
  clone: string;
  remote: string;
  name: string;
  branch: string;
}

/**
 * The templates of one spec file: one folder, a template built once for each copier, name and branch, and one removal
 * of the folder. A copy goes through a staging folder in the test's root and is renamed into place, so the root never
 * holds half a repository, and a copy never writes into a repository that is already there. After `close`, a copy
 * fails: a template built then would have no owner to remove it. A removal waits for the copies the store is serving:
 * `close` during a copy leaves the folder to the copy, which removes it when it ends.
 */
export class RepoTemplates {
  private folder: string | undefined;
  private closed = false;
  private open = 0;
  private readonly copiers: Map<string, string>[] = [];

  /** The folder of the templates is made in `parent`. */
  constructor(private readonly parent: string = tmpdir()) {}

  /** A function that copies a repository and its bare origin under a test's root, built from `commits` as `repoTemplate` says. */
  copier(
    commits: (repo: TemplateRepo) => void,
  ): (root: string, name: string, branch?: string) => { clone: string; remote: string } {
    const built = new Map<string, string>();
    this.copiers.push(built);
    return (root, name, branch = 'main') => {
      this.refuseAfterClose(name);
      this.open += 1;
      try {
        const id = `${name}\0${branch}`;
        let base = built.get(id);
        if (base === undefined) {
          base = this.build(name, branch, commits);
          if (!this.closed) built.set(id, base);
        }
        return copyInto(root, base, name);
      } finally {
        this.open -= 1;
        if (this.closed && this.open === 0) this.removeFolder();
      }
    };
  }

  close(): void {
    this.closed = true;
    for (const built of this.copiers) built.clear();
    if (this.open === 0) this.removeFolder();
  }

  private removeFolder(): void {
    if (this.folder) rmSync(this.folder, { recursive: true, force: true });
    this.folder = undefined;
  }

  private refuseAfterClose(name: string): void {
    if (this.closed) {
      throw new Error(
        `The template of ${name} was asked for after the last test of its spec file ended: a test body ran on.`,
      );
    }
  }

  private build(name: string, branch: string, commits: (repo: TemplateRepo) => void): string {
    this.refuseAfterClose(name);
    this.folder ??= mkdtempSync(join(this.parent, 'swarmloop-git-fixture-'));
    const base = mkdtempSync(join(this.folder, `${name}-`));
    const clone = join(base, name);
    const remote = join(base, `${name}.git`);
    git(base, ['init', '-b', branch, clone]);
    turnOffUpkeep(clone);
    git(base, ['init', '--bare', remote]);
    turnOffUpkeep(remote);
    git(clone, ['remote', 'add', 'origin', remote]);
    commits({ clone, remote, name, branch });
    git(clone, ['push', '-u', 'origin', branch]);
    return base;
  }
}

/**
 * Makes a repository run no git upkeep (`gc --auto`, `maintenance run --auto`) after a write. The worker's
 * GIT_CONFIG_* env does not reach the `receive-pack` that a push to a local path starts, so that process would start an
 * upkeep child in the template's bare origin, which can still be changing its objects while a copy reads them. The
 * setting lives in the repository's own config, and every copy carries it.
 */
function turnOffUpkeep(repo: string): void {
  git(repo, ['config', 'gc.auto', '0']);
  git(repo, ['config', 'maintenance.auto', 'false']);
  git(repo, ['config', 'receive.autoGc', 'false']);
}

/** An empty folder, such as a test makes for a checkout that is not one yet, holds nothing: a copy may take its place. */
function holdsAnything(path: string): boolean {
  return existsSync(path) && (!statSync(path).isDirectory() || readdirSync(path).length > 0);
}

/** The roots being removed, each with the number of removals of it that are still running. */
const removing = new Map<string, number>();

/**
 * Removes a test's root, which copies go into. From the first moment of the removal, a copy into the root or under it
 * fails plainly, so no copy starts in a folder that is going away.
 */
export async function removeCopyRoot(root: string): Promise<void> {
  removing.set(root, (removing.get(root) ?? 0) + 1);
  try {
    await rm(root, { recursive: true, force: true });
  } finally {
    const left = (removing.get(root) ?? 1) - 1;
    if (left === 0) removing.delete(root);
    else removing.set(root, left);
  }
}

function refuseUnderRemoval(root: string): void {
  for (const removed of removing.keys()) {
    if (root === removed || root.startsWith(`${removed}${sep}`)) {
      throw new Error(`${root} is being removed: a copy does not start after its folder's removal began.`);
    }
  }
}

function copyInto(root: string, base: string, name: string): { clone: string; remote: string } {
  refuseUnderRemoval(root);
  const clone = join(root, name);
  const remote = join(root, `${name}.git`);
  mkdirSync(root, { recursive: true });
  for (const path of [clone, remote]) {
    if (holdsAnything(path)) throw new Error(`${path} is already there: a copy does not write into a repository.`);
  }
  const staging = mkdtempSync(join(root, `.${name}-copy-`));
  try {
    cpSync(join(base, name), join(staging, name), { recursive: true });
    cpSync(join(base, `${name}.git`), join(staging, `${name}.git`), { recursive: true });
    renameSync(join(staging, name), clone);
    renameSync(join(staging, `${name}.git`), remote);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
  git(clone, ['remote', 'set-url', 'origin', remote]);
  return { clone, remote };
}

const templates = new RepoTemplates();

afterAll(() => templates.close());

/**
 * A function that copies a repository and its bare origin under a test's root. `commits` makes what the repository
 * starts with; the template is built by it once per spec file for each name and branch, and the branch is pushed after
 * it. In the copy, origin points at the copied bare repository.
 */
export function repoTemplate(
  commits: (repo: TemplateRepo) => void,
): (root: string, name: string, branch?: string) => { clone: string; remote: string } {
  return templates.copier(commits);
}

/** A copy of the main clone and its bare origin under `root`, with origin pointing at the copied bare repository. */
export const copyMainWithOrigin = repoTemplate(({ clone }) => {
  git(clone, ['config', 'user.email', 'dev@example.com']);
  git(clone, ['config', 'user.name', 'Dev']);
  mkdirSync(join(clone, 'src'), { recursive: true });
  writeFileSync(join(clone, 'src', 'readme.ts'), 'export const readme = 1;\n');
  git(clone, ['add', 'src/readme.ts']);
  git(clone, ['commit', '-m', 'init']);
  git(clone, ['switch', '-c', 'holder']);
});
