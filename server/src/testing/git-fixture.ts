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
import { tmpdir } from 'os';
import { join } from 'path';

/** The one file of the shared test helpers that runs git: it owns the real git calls of test setup. */
export function gitOutput(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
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
 * fails: a template built then would have no owner to remove it.
 */
export class RepoTemplates {
  private folder: string | undefined;
  private closed = false;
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
      const id = `${name}\0${branch}`;
      let base = built.get(id);
      if (base === undefined) {
        base = this.build(name, branch, commits);
        built.set(id, base);
      }
      return copyInto(root, base, name);
    };
  }

  close(): void {
    this.closed = true;
    if (this.folder) rmSync(this.folder, { recursive: true, force: true });
    this.folder = undefined;
    for (const built of this.copiers) built.clear();
  }

  private build(name: string, branch: string, commits: (repo: TemplateRepo) => void): string {
    if (this.closed) {
      throw new Error(
        `The template of ${name} was asked for after the last test of its spec file ended: a test body ran on.`,
      );
    }
    this.folder ??= mkdtempSync(join(this.parent, 'swarmloop-git-fixture-'));
    const base = mkdtempSync(join(this.folder, `${name}-`));
    const clone = join(base, name);
    const remote = join(base, `${name}.git`);
    git(base, ['init', '-b', branch, clone]);
    git(base, ['init', '--bare', remote]);
    git(clone, ['remote', 'add', 'origin', remote]);
    commits({ clone, remote, name, branch });
    git(clone, ['push', '-u', 'origin', branch]);
    return base;
  }
}

/** An empty folder, such as a test makes for a checkout that is not one yet, holds nothing: a copy may take its place. */
function holdsAnything(path: string): boolean {
  return existsSync(path) && (!statSync(path).isDirectory() || readdirSync(path).length > 0);
}

function copyInto(root: string, base: string, name: string): { clone: string; remote: string } {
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
