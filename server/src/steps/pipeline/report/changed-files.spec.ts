import { mkdirSync, mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { git } from '../../../testing/git-fixture';
import type { StepContext } from '../../step-core';
import { changedFiles, namedChanged, runChangedFiles } from './changed-files';

const KEY = 'PROJ-400';
const ORIGIN = 'https://gitlab.example/group/demo.git';

/** A repo `demo` under the run's worktrees with two commits: the first adds two files, the second changes one of them. */
function twoCommits(root: string): { cwd: string; base: string; head: string } {
  const cwd = join(root, 'worktrees', KEY, 'demo');
  mkdirSync(cwd, { recursive: true });
  git(cwd, ['init']);
  git(cwd, ['remote', 'add', 'origin', ORIGIN]);
  writeFileSync(join(cwd, 'unit.test.ts'), 'expect(1).toBe(1);\n');
  writeFileSync(join(cwd, 'code.ts'), 'export const a = 1;\n');
  git(cwd, ['add', '.']);
  git(cwd, ['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-m', 'base']);
  const base = git(cwd, ['rev-parse', 'HEAD']);
  writeFileSync(join(cwd, 'unit.test.ts'), 'expect(1).toBeGreaterThan(0);\n');
  git(cwd, ['add', '.']);
  git(cwd, ['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-m', 'loosen']);
  return { cwd, base, head: git(cwd, ['rev-parse', 'HEAD']) };
}

/** A step context of the run, with `repos` as its stored repo list and `baseTips` as its recorded base tips. */
function contextOf(repos: string[] | null, baseTips: Record<string, string> | null): StepContext {
  return {
    opened: { run: { key: KEY, baseTips } },
    reread: async () => repos,
  } as unknown as StepContext;
}

const origins = { originOf: async () => ORIGIN };

describe('changed files', () => {
  it('names the changed files a log names, and none when it names none of them', () => {
    expect(namedChanged(['src/code.ts', 'unit.test.ts'], 'error at src/code.ts:3')).toEqual(['src/code.ts']);
    expect(namedChanged(['src/code.ts'], 'unit.test.ts failed')).toEqual([]);
    expect(namedChanged([], 'src/code.ts failed')).toEqual([]);
  });

  it('lists the files that differ between two commits of a checkout', async () => {
    const root = mkdtempSync(join(tmpdir(), 'swarmloop-changed-'));
    const { cwd, base, head } = twoCommits(root);
    expect(await changedFiles(cwd, base, head)).toEqual(['unit.test.ts']);
  });

  it('is null when git does not know one of the commits', async () => {
    const root = mkdtempSync(join(tmpdir(), 'swarmloop-changed-unknown-'));
    const { cwd, head } = twoCommits(root);
    expect(await changedFiles(cwd, 'f'.repeat(40), head)).toBeNull();
  });

  it('lists the files the run changes from its recorded base tip up to the commit of its project', async () => {
    const root = mkdtempSync(join(tmpdir(), 'swarmloop-changed-run-'));
    const { base, head } = twoCommits(root);
    const files = await runChangedFiles({ root, origins }, contextOf(['demo'], { demo: base }), 'group/demo', head);
    expect(files).toEqual(['unit.test.ts']);
  });

  it('is null when the run has no base tip for the repo, or no repo of its project', async () => {
    const root = mkdtempSync(join(tmpdir(), 'swarmloop-changed-none-'));
    const { head } = twoCommits(root);
    expect(await runChangedFiles({ root, origins }, contextOf(['demo'], null), 'group/demo', head)).toBeNull();
    expect(
      await runChangedFiles({ root, origins }, contextOf(['demo'], { demo: head }), 'group/other', head),
    ).toBeNull();
    expect(await runChangedFiles({ root, origins }, contextOf(null, null), 'group/demo', head)).toBeNull();
  });
});
