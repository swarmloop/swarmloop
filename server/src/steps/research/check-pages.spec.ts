import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { git } from '../../testing/git-fixture';
import { gitWorktree } from '../../testing/git-worktree.spec-helpers';
import { checkPageErrors, pageNamesOf } from './check-pages';

const size = { width: 20, height: 10 };

function manifest(...names: string[]): string {
  return JSON.stringify({
    version: 1,
    image: 'node:22',
    screens: {
      serve: 'npm start',
      url: 'http://localhost:3000',
      pages: names.map((name) => ({ name, path: `/${name}`, sizes: [size], paths: [] })),
    },
  });
}

describe('pageNamesOf', () => {
  const folders: string[] = [];
  afterAll(() => folders.forEach((folder) => rmSync(folder, { recursive: true, force: true })));

  function mounted(text: string | null): { hostPath: string; containerPath: string } {
    const hostPath = mkdtempSync(join(tmpdir(), 'swarmloop-pages-'));
    folders.push(hostPath);
    gitWorktree(hostPath);
    if (text) {
      writeFileSync(join(hostPath, '.swarmloop.json'), text);
      git(hostPath, ['add', '.swarmloop.json']);
      git(hostPath, ['-c', 'user.email=a@b.c', '-c', 'user.name=a', 'commit', '-q', '-m', 'manifest']);
    }
    return { hostPath, containerPath: '/work/x' };
  }

  it('gathers the page names of every mounted repository, once each', async () => {
    const mounts = [mounted(manifest('overview', 'run')), mounted(manifest('run', 'settings'))];
    expect(await pageNamesOf(mounts)).toEqual(['overview', 'run', 'settings']);
  });

  it('is none for a project that names no screens', async () => {
    expect(await pageNamesOf([mounted(null)])).toEqual([]);
    expect(await pageNamesOf([])).toEqual([]);
  });
});

describe('checkPageErrors', () => {
  const known = ['overview', 'run'];

  it('keeps a known name and an answer with none', () => {
    expect(checkPageErrors(['run'], known, null)).toEqual([]);
    expect(checkPageErrors([], known, null)).toEqual([]);
    expect(checkPageErrors(undefined, known, null)).toEqual([]);
  });

  it('makes a name outside screens.pages an error that says to ask a person', () => {
    const [error, ...rest] = checkPageErrors(['run', 'billing'], known, null);
    expect(rest).toEqual([]);
    expect(error).toContain('billing is not a page in screens.pages (pages: overview, run)');
    expect(error).toContain('ask a person in questions which page is meant');
  });

  it("makes a subtask's name outside the parent's pages an error, a missing parent list counting as none", () => {
    expect(checkPageErrors(['run'], known, ['run'])).toEqual([]);
    expect(checkPageErrors(['overview'], known, ['run'])).toEqual([
      'overview is not a page the run that started this task checks (run); a page beyond them is a question for it.',
    ]);
    expect(checkPageErrors(['run'], known, [])).toHaveLength(1);
  });
});
