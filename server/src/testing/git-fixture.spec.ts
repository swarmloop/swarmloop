import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { copyMainWithOrigin, git, RepoTemplates, removeCopyRoot, repoTemplate } from './git-fixture';

const roots: string[] = [];
const owners: RepoTemplates[] = [];

function owner(parent?: string): RepoTemplates {
  const made = new RepoTemplates(parent);
  owners.push(made);
  return made;
}

function newRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'swarmloop-git-fixture-spec-'));
  roots.push(root);
  return root;
}

const initial = ({ clone }: { clone: string }) => {
  git(clone, ['config', 'user.email', 'dev@example.com']);
  git(clone, ['config', 'user.name', 'Dev']);
  writeFileSync(join(clone, 'file.txt'), 'one\n');
  git(clone, ['add', 'file.txt']);
  git(clone, ['commit', '-m', 'file']);
};

function copy(): { clone: string; remote: string } {
  const root = mkdtempSync(join(tmpdir(), 'swarmloop-git-fixture-spec-'));
  roots.push(root);
  return copyMainWithOrigin(root, 'demo');
}

function commit(clone: string, file: string): void {
  git(clone, ['switch', '-c', `work-${file}`]);
  git(clone, ['commit', '--allow-empty', '-m', file]);
}

function resolves(cwd: string, ref: string): boolean {
  try {
    git(cwd, ['rev-parse', '--verify', ref]);
    return true;
  } catch {
    return false;
  }
}

afterEach(() => {
  for (const made of owners.splice(0)) made.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('git fixture', () => {
  it('two copies are independent', () => {
    const first = copy();
    const second = copy();
    commit(first.clone, 'one');
    expect(resolves(first.clone, 'work-one')).toBe(true);
    expect(resolves(second.clone, 'work-one')).toBe(false);
    expect(resolves(second.remote, 'work-one')).toBe(false);
  });

  it('git in a copy runs without the upkeep child it starts after each write', () => {
    const { clone } = copy();
    expect(git(clone, ['config', '--get', 'maintenance.auto'])).toBe('false');
    expect(git(clone, ['config', '--get', 'gc.auto'])).toBe('0');
  });

  it("a template's clone and bare origin are made without git's upkeep", () => {
    const { clone, remote } = owner().copier(initial)(newRoot(), 'demo');
    for (const repo of [clone, remote]) {
      expect(git(repo, ['config', '--local', '--get', 'gc.auto'])).toBe('0');
      expect(git(repo, ['config', '--local', '--get', 'maintenance.auto'])).toBe('false');
      expect(git(repo, ['config', '--local', '--get', 'receive.autogc'])).toBe('false');
    }
  });

  it('no upkeep child runs once a template is built', () => {
    const trace = join(newRoot(), 'trace.json');
    const before = process.env.GIT_TRACE2_EVENT;
    process.env.GIT_TRACE2_EVENT = trace;
    try {
      owner().copier(initial)(newRoot(), 'demo');
    } finally {
      if (before === undefined) delete process.env.GIT_TRACE2_EVENT;
      else process.env.GIT_TRACE2_EVENT = before;
    }
    const events = readFileSync(trace, 'utf8')
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map((line) => JSON.parse(line) as { event: string; argv?: string[] });
    const upkeep = events.filter(
      (event) =>
        event.event === 'child_start' && (event.argv ?? []).some((arg) => arg === 'maintenance' || arg === 'gc'),
    );
    expect(upkeep).toEqual([]);
  });

  it('a push reaches the copied origin only', () => {
    const first = copy();
    const second = copy();
    commit(first.clone, 'two');
    git(first.clone, ['push', 'origin', 'work-two']);
    expect(resolves(first.remote, 'work-two')).toBe(true);
    expect(resolves(second.remote, 'work-two')).toBe(false);
    expect(resolves(copy().remote, 'work-two')).toBe(false);
  });

  it('a template holds the commits it was made with and pushes its branch to the copied origin', () => {
    const fileTemplate = repoTemplate(({ clone, name }) => {
      writeFileSync(join(clone, 'file.txt'), `${name}\n`);
      git(clone, ['add', 'file.txt']);
      git(clone, ['-c', 'user.email=dev@example.com', '-c', 'user.name=Dev', 'commit', '-m', 'file']);
    });
    const root = mkdtempSync(join(tmpdir(), 'swarmloop-git-fixture-spec-'));
    roots.push(root);

    const { clone, remote } = fileTemplate(root, 'demo', 'trunk');

    expect(git(clone, ['rev-parse', '--abbrev-ref', 'HEAD'])).toBe('trunk');
    expect(git(clone, ['log', '-1', '--format=%s'])).toBe('file');
    expect(git(remote, ['log', '-1', '--format=%s', 'trunk'])).toBe('file');
    expect(git(clone, ['remote', 'get-url', 'origin'])).toBe(remote);
  });

  it('templates that share a repository name do not share a copy', () => {
    const marked = (mark: string) =>
      repoTemplate(({ clone }) => {
        writeFileSync(join(clone, mark), `${mark}\n`);
        git(clone, ['add', mark]);
        git(clone, ['-c', 'user.email=dev@example.com', '-c', 'user.name=Dev', 'commit', '-m', mark]);
      });
    const first = mkdtempSync(join(tmpdir(), 'swarmloop-git-fixture-spec-'));
    const second = mkdtempSync(join(tmpdir(), 'swarmloop-git-fixture-spec-'));
    roots.push(first, second);

    const a = marked('a.txt')(first, 'demo').clone;
    const b = marked('b.txt')(second, 'demo').clone;

    expect(existsSync(join(a, 'a.txt'))).toBe(true);
    expect(existsSync(join(a, 'b.txt'))).toBe(false);
    expect(existsSync(join(b, 'b.txt'))).toBe(true);
    expect(existsSync(join(b, 'a.txt'))).toBe(false);
  });

  it('copies from one template stay whole while other copies are written', () => {
    const copier = owner().copier(initial);
    const head = git(copier(newRoot(), 'demo').clone, ['rev-parse', 'main']);

    for (const file of ['a', 'b', 'c']) {
      const written = copier(newRoot(), 'demo');
      commit(written.clone, file);
      git(written.clone, ['push', 'origin', `work-${file}`]);
      const next = copier(newRoot(), 'demo');
      expect(git(next.clone, ['rev-parse', 'main'])).toBe(head);
      expect(git(next.remote, ['rev-parse', 'main'])).toBe(head);
      expect(resolves(next.clone, `work-${file}`)).toBe(false);
      expect(resolves(next.remote, `work-${file}`)).toBe(false);
    }
  });

  it('a copy never writes into a repository that is already there', () => {
    const copier = owner().copier(initial);
    const root = newRoot();
    const { clone } = copier(root, 'demo');
    commit(clone, 'kept');
    const head = git(clone, ['rev-parse', 'HEAD']);

    expect(() => copier(root, 'demo')).toThrow('already there');

    expect(git(clone, ['rev-parse', 'HEAD'])).toBe(head);
    expect(git(clone, ['rev-parse', '--abbrev-ref', 'HEAD'])).toBe('work-kept');
    expect(readdirSync(root).sort()).toEqual(['demo', 'demo.git']);
  });

  it('a copy after the template is removed fails plainly and builds no new template', () => {
    const parent = newRoot();
    const made = owner(parent);
    const copier = made.copier(initial);
    copier(newRoot(), 'demo');
    made.close();
    const before = readdirSync(parent);

    expect(() => copier(newRoot(), 'demo')).toThrow('after the last test of its spec file ended');

    expect(readdirSync(parent)).toEqual(before);
  });

  it('two owners, as two workers, keep their own templates', () => {
    const first = owner();
    const second = owner();
    const copyFirst = first.copier(initial);
    const copySecond = second.copier(initial);
    copyFirst(newRoot(), 'demo');
    copySecond(newRoot(), 'demo');

    first.close();

    const { clone } = copySecond(newRoot(), 'demo');
    expect(git(clone, ['log', '-1', '--format=%s'])).toBe('file');
  });

  it('a copy takes the place of an empty folder', () => {
    const root = newRoot();
    mkdirSync(join(root, 'demo'));

    const { clone } = owner().copier(initial)(root, 'demo');

    expect(git(clone, ['log', '-1', '--format=%s'])).toBe('file');
  });

  it('a template removal during a copy waits for the copy to end', () => {
    const parent = newRoot();
    const made = owner(parent);
    const copier = made.copier((repo) => {
      initial(repo);
      made.close();
    });
    const root = newRoot();

    const { clone, remote } = copier(root, 'demo');

    expect(git(clone, ['log', '-1', '--format=%s'])).toBe('file');
    expect(git(clone, ['remote', 'get-url', 'origin'])).toBe(remote);
    expect(readdirSync(parent)).toEqual([]);
    expect(() => copier(newRoot(), 'demo')).toThrow('after the last test of its spec file ended');
  });

  it('a copy does not start in a folder whose removal began', async () => {
    const copier = owner().copier(initial);
    const root = newRoot();

    const removal = removeCopyRoot(root);

    expect(() => copier(root, 'demo')).toThrow('is being removed');
    expect(() => copier(join(root, 'nested'), 'demo')).toThrow('is being removed');
    await removal;
    expect(existsSync(root)).toBe(false);
  });
});
