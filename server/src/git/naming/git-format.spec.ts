import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { commitFiles, makeRepo, runGit, writeFiles } from '../repo.spec-helpers';
import { readGitFormat } from './git-format';

const dirs: string[] = [];

function repo(files: Record<string, string>): string {
  const dir = makeRepo(files);
  dirs.push(dir);
  return dir;
}

function head(dir: string): string {
  return runGit(dir, ['rev-parse', 'HEAD']).trim();
}

function manifest(commit: string): string {
  return JSON.stringify({ version: 1, git: { commit } });
}

afterAll(() => dirs.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

const NONE = { branch: null, commit: null, title: null, target: null };
const CONVENTIONAL = '{type}[({scope})]: {subject}';

describe('readGitFormat', () => {
  it('is the built-in format for a repository with nothing of its own', async () => {
    const dir = repo({ 'package.json': '{"name":"swarm-api","engines":{"node":"22"}}' });
    expect(await readGitFormat(dir, null, [], 'demo')).toEqual(NONE);
  });

  it('is the built-in format for a tree that is not a repository', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'git-format-'));
    dirs.push(dir);
    writeFileSync(join(dir, 'commitlint.config.js'), 'module.exports = {}');
    expect(await readGitFormat(dir, null, [], 'demo')).toEqual(NONE);
  });

  it('reads Conventional Commits from a commitlint config', async () => {
    const dir = repo({ 'commitlint.config.js': 'module.exports = {}' });
    expect(await readGitFormat(dir, null, [], 'demo')).toEqual({ ...NONE, commit: CONVENTIONAL, title: CONVENTIONAL });
  });

  it('detects commitizen in package.json', async () => {
    const body = JSON.stringify({ config: { commitizen: { path: 'cz-conventional-changelog' } } });
    expect((await readGitFormat(repo({ 'package.json': body }), null, [], 'demo')).commit).toBe(CONVENTIONAL);
  });

  it('ignores a package.json that does not parse', async () => {
    expect(await readGitFormat(repo({ 'package.json': '{' }), null, [], 'demo')).toEqual(NONE);
  });

  it('lets the manifest beat commitlint, per key', async () => {
    const committed = JSON.stringify({ version: 1, git: { commit: '[{ticket} ]{subject}', target: 'develop' } });
    const dir = repo({ '.swarmloop.json': committed, '.commitlintrc.json': '{}' });
    expect(await readGitFormat(dir, null, [], 'demo')).toEqual({
      branch: null,
      commit: '[{ticket} ]{subject}',
      title: CONVENTIONAL,
      target: 'develop',
    });
  });

  it('reads the rule HEAD commits over a worktree file that was edited', async () => {
    const dir = repo({ '.swarmloop.json': manifest('{subject}') });
    writeFiles(dir, { '.swarmloop.json': manifest('edited: {subject}') });
    expect((await readGitFormat(dir, null, [], 'demo')).commit).toBe('{subject}');
  });

  it('reads the rule HEAD commits over a worktree file that holds conflict markers', async () => {
    const dir = repo({ '.swarmloop.json': manifest('{subject}') });
    writeFiles(dir, {
      '.swarmloop.json':
        '<<<<<<< HEAD\n{"version":1,"git":{"commit":"a"}}\n=======\n{"version":1,"git":{"commit":"b"}}\n>>>>>>> main\n',
    });
    expect((await readGitFormat(dir, null, [], 'demo')).commit).toBe('{subject}');
  });

  it('reads the run base commit when the manifest HEAD commits does not parse', async () => {
    const dir = repo({ '.swarmloop.json': manifest('{subject}') });
    const base = head(dir);
    commitFiles(dir, { '.swarmloop.json': '{"version": 1,' });
    expect((await readGitFormat(dir, base, [], 'demo')).commit).toBe('{subject}');
  });

  it('throws the HEAD error when the base commit does not parse either', async () => {
    const dir = repo({ '.swarmloop.json': '{' });
    const base = head(dir);
    commitFiles(dir, { '.swarmloop.json': '{"version": 1,' });
    await expect(readGitFormat(dir, base, [], 'demo')).rejects.toThrow('is not valid JSON after an edit, line 1');
  });

  it('reads a committed link that leaves the tree as no file', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'git-format-link-'));
    dirs.push(outside);
    writeFileSync(join(outside, 'other.json'), JSON.stringify({ version: 1, git: { branch: 'stolen/{key}' } }));
    const dir = repo({ 'README.md': 'x\n' });
    symlinkSync(join(outside, 'other.json'), join(dir, '.swarmloop.json'));
    runGit(dir, ['add', '-A']);
    runGit(dir, ['commit', '-q', '-m', 'link']);
    expect(await readGitFormat(dir, null, [], 'demo')).toEqual(NONE);
  });
});
