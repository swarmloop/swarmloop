import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import type { Readable } from 'stream';
import { git } from '../../testing/git-fixture';
import type { ServicesFailed } from './failed';
import { pathKind, withFileTar, withFolderTar, type RepositoryAt } from './repository-paths';

/** The entries of a tar: the name and the text of each file, read from its 512-byte headers. */
async function entriesOf(tar: Readable): Promise<Record<string, string>> {
  const chunks: Buffer[] = [];
  for await (const chunk of tar) {
    chunks.push(chunk as Buffer);
  }
  const bytes = Buffer.concat(chunks);
  const entries: Record<string, string> = {};
  for (let at = 0; at + 512 <= bytes.length && bytes[at] !== 0;) {
    const name = bytes
      .subarray(at, at + 100)
      .toString('utf8')
      .replace(/\0.*$/s, '');
    const size = parseInt(
      bytes
        .subarray(at + 124, at + 136)
        .toString('utf8')
        .replace(/\0.*$/s, '')
        .trim(),
      8,
    );
    const flag = String.fromCharCode(bytes[at + 156] ?? 0);
    if (flag === '0' || flag === '\0') {
      entries[name] = bytes.subarray(at + 512, at + 512 + size).toString('utf8');
    }
    at += 512 + Math.ceil(size / 512) * 512;
  }
  return entries;
}

describe('repository paths at a commit', () => {
  let folder: string;
  let repo: RepositoryAt;

  beforeAll(() => {
    folder = mkdtempSync(join(tmpdir(), 'swarmloop-paths-spec-'));
    git(folder, ['init', '-q']);
    mkdirSync(join(folder, 'conf', 'inner'), { recursive: true });
    writeFileSync(join(folder, 'conf', 'app.ini'), 'committed ini');
    writeFileSync(join(folder, 'conf', 'inner', 'deep.txt'), 'deep');
    writeFileSync(join(folder, 'secret.txt'), 'committed secret');
    git(folder, ['add', '.']);
    git(folder, ['-c', 'user.name=t', '-c', 'user.email=t@example.test', 'commit', '-q', '-m', 'first']);
    const commit = git(folder, ['rev-parse', 'HEAD']);
    writeFileSync(join(folder, 'secret.txt'), 'edited after the commit');
    repo = { path: folder, commit };
  });

  afterAll(() => rmSync(folder, { recursive: true, force: true }));

  describe('pathKind', () => {
    it('tells a folder from a file at the commit', async () => {
      expect(await pathKind(repo, 'db', 'conf')).toBe('folder');
      expect(await pathKind(repo, 'db', 'secret.txt')).toBe('file');
    });

    it("takes the repository's own root as a folder", async () => {
      expect(await pathKind(repo, 'db', '.')).toBe('folder');
    });

    it('fails the service when the path is not in the commit, naming the service, the path and the commit', async () => {
      await expect(pathKind(repo, 'db', 'missing.txt')).rejects.toThrow(
        `service db did not start:\nmissing.txt is not a file or folder of the repository at ${repo.commit}`,
      );
      const failure = await pathKind(repo, 'db', 'missing.txt').catch((error: unknown) => error);
      expect((failure as ServicesFailed).service).toBe('db');
    });
  });

  describe('withFolderTar', () => {
    it("holds the folder's files at its root, as committed", async () => {
      const entries = await withFolderTar(repo, 'conf', entriesOf);
      expect(entries).toEqual({ 'app.ini': 'committed ini', 'inner/deep.txt': 'deep' });
    });

    it('holds the whole repository for its root', async () => {
      const entries = await withFolderTar(repo, '.', entriesOf);
      expect(Object.keys(entries).sort()).toEqual(['conf/app.ini', 'conf/inner/deep.txt', 'secret.txt']);
      expect(entries['secret.txt']).toBe('committed secret');
    });

    it('removes its temporary folder after use resolves and after it rejects', async () => {
      let seen = '';
      await withFolderTar(repo, 'conf', (tar) => {
        seen = dirname((tar as unknown as { path: string }).path);
        return entriesOf(tar);
      });
      expect(existsSync(seen)).toBe(false);
      await expect(
        withFolderTar(repo, 'conf', (tar) => {
          seen = dirname((tar as unknown as { path: string }).path);
          return Promise.reject(new Error('fill failed'));
        }),
      ).rejects.toThrow('fill failed');
      expect(existsSync(seen)).toBe(false);
    });
  });

  describe('withFileTar', () => {
    it('holds exactly one entry named for the target, with the committed bytes', async () => {
      const entries = await withFileTar(repo, 'secret.txt', 'db-password', entriesOf);
      expect(entries).toEqual({ 'db-password': 'committed secret' });
    });

    it('names the entry with its folders, so unpacking at the root makes the folders the image lacks', async () => {
      const entries = await withFileTar(repo, 'secret.txt', 'run/secrets/db-password', entriesOf);
      expect(entries).toEqual({ 'run/secrets/db-password': 'committed secret' });
    });

    it('takes a file out of a folder with no folder in the entry name', async () => {
      const entries = await withFileTar(repo, 'conf/app.ini', 'app.ini', entriesOf);
      expect(entries).toEqual({ 'app.ini': 'committed ini' });
    });

    it('removes its temporary folder after use resolves and after it rejects', async () => {
      let seen = '';
      const use = (outcome: () => Promise<unknown>) => (tar: Readable) => {
        seen = dirname((tar as unknown as { path: string }).path);
        return outcome();
      };
      await withFileTar(
        repo,
        'secret.txt',
        'x',
        use(() => Promise.resolve()),
      );
      expect(existsSync(seen)).toBe(false);
      await expect(
        withFileTar(
          repo,
          'secret.txt',
          'x',
          use(() => Promise.reject(new Error('copy failed'))),
        ),
      ).rejects.toThrow('copy failed');
      expect(existsSync(seen)).toBe(false);
    });
  });
});
