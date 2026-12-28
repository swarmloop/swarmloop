import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { LearnedRules } from '../../../git/naming/learned-rules';
import { copyMainWithOrigin, git } from '../../../testing/git-fixture';
import { GitRulesWriter } from './git-rules-writer';

const roots: string[] = [];

function repository(
  files: Record<string, string> = {},
  name = 'demo',
): {
  path: string;
  mounts: { hostPath: string; containerPath: string }[];
} {
  const root = mkdtempSync(join(tmpdir(), 'swarmloop-rules-writer-'));
  roots.push(root);
  const { clone } = copyMainWithOrigin(root, name);
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(clone, name, '..'), { recursive: true });
    writeFileSync(join(clone, name), text);
    git(clone, ['add', name]);
  }
  if (Object.keys(files).length) git(clone, ['commit', '-m', 'environment']);
  return { path: clone, mounts: [{ hostPath: clone, containerPath: '/work' }] };
}

const manifest = (path: string): unknown => JSON.parse(readFileSync(join(path, '.swarmloop.json'), 'utf8'));
const worktreeFile = (path: string, text: string): void => writeFileSync(join(path, '.swarmloop.json'), text);

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

describe('GitRulesWriter', () => {
  it('adds the rules to an existing .swarmloop.json, keeps its other keys and records what it learned', async () => {
    const { path, mounts } = repository({
      '.swarmloop.json': JSON.stringify({ version: 1, image: 'node:22', git: { target: 'develop', commit: 'old' } }),
    });
    const written = await new GitRulesWriter().write(
      mounts,
      { commit: '{type}: {subject}', branch: 'work/{slug}' },
      [],
      null,
    );
    expect(written.note).toBe('');
    expect(written.learned?.rules).toEqual({ commit: '{type}: {subject}', branch: 'work/{slug}' });
    expect(Object.values(written.learned?.was ?? {})).toEqual([{ target: 'develop', commit: 'old' }]);
    expect(manifest(path)).toEqual({
      version: 1,
      image: 'node:22',
      git: { target: 'develop', commit: '{type}: {subject}', branch: 'work/{slug}' },
    });
  });

  it('creates a manifest with the version and the git section when the repository has no environment file', async () => {
    const { path, mounts } = repository();
    const written = await new GitRulesWriter().write(mounts, { title: '[{ticket} ]{subject}' }, [], null);
    expect(written.note).toBe('');
    expect(manifest(path)).toEqual({ version: 1, git: { title: '[{ticket} ]{subject}' } });
  });

  it('writes no file for a devcontainer-only repository and returns the lines to add', async () => {
    const { path, mounts } = repository({ '.devcontainer/devcontainer.json': '{"image":"node:22"}' });
    const written = await new GitRulesWriter().write(mounts, { commit: '{type}: {subject}' }, [], null);
    expect(() => readFileSync(join(path, '.swarmloop.json'))).toThrow();
    expect(written.note).toContain('.swarmloop.json');
    expect(written.note).toContain('"commit": "{type}: {subject}"');
    expect(written.learned?.was).toEqual({});
  });

  it('keeps both rules when two writes reach one file together', async () => {
    const { path, mounts } = repository();
    const writer = new GitRulesWriter();
    await Promise.all([
      writer.write(mounts, { branch: 'a/{slug}' }, [], null),
      writer.write(mounts, { commit: '{subject}' }, [], null),
    ]);
    expect(manifest(path)).toEqual({ version: 1, git: { branch: 'a/{slug}', commit: '{subject}' } });
  });

  it('writes nothing and records nothing for missing or empty rules', async () => {
    const { path, mounts } = repository();
    const writer = new GitRulesWriter();
    expect(await writer.write(mounts, undefined, [], null)).toEqual({ note: '', learned: null });
    expect(await writer.write(mounts, {}, [], null)).toEqual({ note: '', learned: null });
    expect(() => readFileSync(join(path, '.swarmloop.json'))).toThrow();
  });

  it('leaves a worktree file with conflict markers byte for byte and still returns the record', async () => {
    const { path, mounts } = repository({ '.swarmloop.json': JSON.stringify({ version: 1, git: { target: 'main' } }) });
    const conflicted = '<<<<<<< HEAD\n{"version": 1}\n=======\n{"version": 2}\n>>>>>>> main\n';
    worktreeFile(path, conflicted);
    const written = await new GitRulesWriter().write(mounts, { commit: '{subject}' }, [], null);
    expect(readFileSync(join(path, '.swarmloop.json'), 'utf8')).toBe(conflicted);
    expect(written.learned?.rules).toEqual({ commit: '{subject}' });
  });

  it('skips a repository whose committed manifest does not parse, and the checks report it', async () => {
    const { path, mounts } = repository({ '.swarmloop.json': '{"version": 1,' });
    const written = await new GitRulesWriter().write(mounts, { commit: '{subject}' }, [], null);
    expect(readFileSync(join(path, '.swarmloop.json'), 'utf8')).toBe('{"version": 1,');
    expect(written.learned?.was).toEqual({});
  });

  it('puts the learned rules still in force into the file beside the new ones', async () => {
    const { path, mounts } = repository({
      '.swarmloop.json': JSON.stringify({ version: 1, git: { target: 'main', commit: 'old' } }),
    });
    const learned: LearnedRules[] = [
      { rules: { commit: 'learned' }, was: { demo: { target: 'main', commit: 'old' } } },
    ];
    await new GitRulesWriter().write(mounts, { branch: 'work/{slug}' }, learned, null);
    expect(manifest(path)).toEqual({
      version: 1,
      git: { target: 'main', commit: 'learned', branch: 'work/{slug}' },
    });
  });

  it('keeps an uncommitted edit of a committed key when a learned rule is in force', async () => {
    const { path, mounts } = repository({
      '.swarmloop.json': JSON.stringify({ version: 1, git: { target: 'develop', commit: 'old' } }),
    });
    worktreeFile(path, JSON.stringify({ version: 1, git: { target: 'mine', commit: 'old' } }));
    const learned: LearnedRules[] = [
      { rules: { commit: 'learned' }, was: { demo: { target: 'develop', commit: 'old' } } },
    ];
    await new GitRulesWriter().write(mounts, undefined, learned, null);
    expect(manifest(path)).toEqual({ version: 1, git: { target: 'mine', commit: 'learned' } });
  });

  it('does not put back a learned value that the person removed from the file', async () => {
    const { path, mounts } = repository({ '.swarmloop.json': JSON.stringify({ version: 1, git: { commit: 'old' } }) });
    worktreeFile(path, JSON.stringify({ version: 1, git: {} }));
    const learned: LearnedRules[] = [{ rules: { commit: 'learned' }, was: { demo: { commit: 'old' } } }];
    await new GitRulesWriter().write(mounts, undefined, learned, null);
    expect(manifest(path)).toEqual({ version: 1, git: {} });
  });

  it('adopts only the keys a person changed in the file and did not commit', async () => {
    const { path, mounts } = repository({
      '.swarmloop.json': JSON.stringify({ version: 1, git: { commit: 'old', target: 'develop' } }),
    });
    worktreeFile(path, JSON.stringify({ version: 1, git: { commit: 'mine', target: 'develop' } }));
    const [record] = await new GitRulesWriter().adopt(mounts, [], null);
    expect(record?.rules).toEqual({ commit: 'mine' });
    expect(Object.values(record?.was ?? {})).toEqual([{ commit: 'old', target: 'develop' }]);
  });

  it('keeps the value a person changed in each repository with that repository', async () => {
    const api = repository({ '.swarmloop.json': JSON.stringify({ version: 1, git: { commit: 'old' } }) }, 'api');
    const web = repository({ '.swarmloop.json': JSON.stringify({ version: 1, git: { commit: 'old' } }) }, 'web');
    worktreeFile(api.path, JSON.stringify({ version: 1, git: { commit: 'api value' } }));
    worktreeFile(web.path, JSON.stringify({ version: 1, git: { commit: 'web value' } }));
    const records = await new GitRulesWriter().adopt([...api.mounts, ...web.mounts], [], null);
    expect(records).toEqual([
      { rules: { commit: 'api value' }, was: { api: { commit: 'old' } } },
      { rules: { commit: 'web value' }, was: { web: { commit: 'old' } } },
    ]);
  });

  it('adopts nothing from a file that still holds the committed values', async () => {
    const { path, mounts } = repository({ '.swarmloop.json': JSON.stringify({ version: 1, git: { commit: 'old' } }) });
    worktreeFile(path, JSON.stringify({ version: 1, git: { commit: 'old' } }));
    expect(await new GitRulesWriter().adopt(mounts, [], null)).toEqual([]);
  });

  it('adopts nothing from a value the schema refuses', async () => {
    const { path, mounts } = repository({ '.swarmloop.json': JSON.stringify({ version: 1, git: { commit: 'old' } }) });
    worktreeFile(path, JSON.stringify({ version: 1, git: { commit: 5 } }));
    expect(await new GitRulesWriter().adopt(mounts, [], null)).toEqual([]);
  });

  it('adopts nothing through a link and does not stage one', async () => {
    const { path, mounts } = repository({ '.swarmloop.json': JSON.stringify({ version: 1, git: { commit: 'old' } }) });
    const outside = join(path, '..', 'linked.json');
    writeFileSync(outside, JSON.stringify({ version: 1, git: { commit: 'linked' } }));
    rmSync(join(path, '.swarmloop.json'));
    symlinkSync(outside, join(path, '.swarmloop.json'));
    const writer = new GitRulesWriter();
    expect(await writer.adopt(mounts, [], null)).toEqual([]);
    expect(await writer.parses(path)).toBe(false);
  });

  it('adopts nothing from a file that does not parse', async () => {
    const { path, mounts } = repository({ '.swarmloop.json': JSON.stringify({ version: 1, git: { commit: 'old' } }) });
    worktreeFile(path, '<<<<<<< HEAD\n{"version": 1, "git": {"commit": "mine"}}\n');
    expect(await new GitRulesWriter().adopt(mounts, [], null)).toEqual([]);
  });

  it('adopts nothing for a value a learned rule already puts in force', async () => {
    const { path, mounts } = repository({ '.swarmloop.json': JSON.stringify({ version: 1, git: { commit: 'old' } }) });
    const learned: LearnedRules[] = [{ rules: { commit: 'learned' }, was: { demo: { commit: 'old' } } }];
    worktreeFile(path, JSON.stringify({ version: 1, git: { commit: 'learned' } }));
    expect(await new GitRulesWriter().adopt(mounts, learned, null)).toEqual([]);
  });

  it.each([true, false])(
    'refuses a symbolic link in place of the file and writes nothing behind it (target exists: %s)',
    async (exists) => {
      const { path, mounts } = repository();
      const outside = join(path, '..', 'outside.json');
      if (exists) writeFileSync(outside, '{"version":1}\n');
      symlinkSync(outside, join(path, '.swarmloop.json'));
      await expect(new GitRulesWriter().write(mounts, { commit: '{subject}' }, [], null)).rejects.toThrow(
        'symbolic link',
      );
      expect(exists ? readFileSync(outside, 'utf8') : existsSync(outside)).toBe(exists ? '{"version":1}\n' : false);
    },
  );
});
