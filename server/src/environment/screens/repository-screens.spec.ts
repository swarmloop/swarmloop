import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { commitFiles, makeRepo } from '../../git/repo.spec-helpers';
import { git } from '../../testing/git-fixture';
import { repositoryScreens } from './repository-screens';

const dirs: string[] = [];

function repo(files: Record<string, string>): string {
  const dir = makeRepo(files);
  dirs.push(dir);
  return dir;
}

function manifest(screens: unknown): string {
  return JSON.stringify({ version: 1, image: 'node:22', screens });
}

/** Writes the manifest into the folder without committing it, as an agent's edit does. */
function edit(dir: string, text: string): void {
  writeFileSync(join(dir, '.swarmloop.json'), text);
}

const SCREENS = {
  serve: 'npm start',
  url: 'http://localhost:3000',
  pages: [{ name: 'home', path: '/', sizes: [{ width: 1440, height: 900 }] }],
};

const EDITS: [string, unknown][] = [
  ['pages', [{ name: 'about', path: '/about', sizes: [{ width: 390, height: 844 }] }]],
  ['serve', 'npm run dev'],
  ['url', 'http://localhost:4000'],
  ['build', 'npm run build'],
  ['signIn', { command: 'node sign-in.js' }],
  ['fonts', ['fonts/inter.woff2']],
  ['hosts', ['cdn.example.com']],
  ['schemes', ['light', 'dark']],
];

afterAll(() => {
  dirs.forEach((dir) => rmSync(dir, { recursive: true, force: true }));
});

describe('repositoryScreens', () => {
  it('names the pages of a committed manifest that parses, at the last commit', async () => {
    const dir = repo({ '.swarmloop.json': manifest(SCREENS) });
    const head = git(dir, ['rev-parse', '--short=7', 'HEAD']);
    expect(await repositoryScreens(dir)).toMatchObject({ pages: ['home'], version: `the last commit (${head})` });
  });

  it.each(EDITS)('reads an uncommitted edit of %s with the version of the tree as it is', async (key, value) => {
    const dir = repo({ '.swarmloop.json': manifest(SCREENS) });
    edit(dir, manifest({ ...SCREENS, [key]: value }));
    const found = await repositoryScreens(dir);
    expect(found?.environment.screens).toMatchObject({ [key]: value });
    expect(found?.version).toMatch(/^the tree as it is \([0-9a-f]{7}\)$/);
  });

  it('reads the manifest at an explicit tree, not the edit in the folder', async () => {
    const dir = repo({ '.swarmloop.json': manifest(SCREENS) });
    edit(dir, manifest({ ...SCREENS, serve: 'npm run dev' }));
    const tree = git(dir, ['rev-parse', 'HEAD^{tree}']);
    const found = await repositoryScreens(dir, tree);
    expect(found?.environment.screens?.serve).toBe('npm start');
    expect(found?.version).toBe(`the tree as it is (${tree.slice(0, 7)})`);
  });

  it('names no screens with a tree for a folder whose manifest names none, with no git read', async () => {
    // Not a git repository: a git read here would throw, so a null answer shows that none was made.
    const dir = mkdtempSync(join(tmpdir(), 'swarmloop-plain-tree-'));
    dirs.push(dir);
    writeFileSync(join(dir, '.swarmloop.json'), JSON.stringify({ version: 1, image: 'node:22' }));
    expect(await repositoryScreens(dir, 'a'.repeat(40))).toBeNull();
  });

  it('falls back to the last commit whose file parses when the uncommitted edit does not parse', async () => {
    const dir = repo({ '.swarmloop.json': manifest(SCREENS) });
    edit(dir, '{"version": 1,\n');
    const found = await repositoryScreens(dir);
    expect(found?.pages).toEqual(['home']);
    expect(found?.version).toMatch(/^the last commit whose file parses \([0-9a-f]{7}\)$/);
  });

  it('falls back to the last commit whose file parses when the uncommitted edit breaks the schema', async () => {
    const dir = repo({ '.swarmloop.json': manifest(SCREENS) });
    edit(dir, manifest({ ...SCREENS, pages: 'home' }));
    expect(await repositoryScreens(dir)).toMatchObject({ pages: ['home'] });
  });

  it('names no screens for a committed manifest that does not parse, so an agent can still start', async () => {
    const dir = repo({ '.swarmloop.json': '<<<<<<< HEAD\n{"version": 1, "screens": {}}\n=======\n>>>>>>> main\n' });
    expect(await repositoryScreens(dir)).toBeNull();
  });

  it('names the screens of the newest commit whose manifest parses, when the head commit breaks the file', async () => {
    const dir = repo({ '.swarmloop.json': manifest(SCREENS) });
    commitFiles(dir, { '.swarmloop.json': '{"version": 1,\n' });
    expect(await repositoryScreens(dir)).toMatchObject({ pages: ['home'] });
  });

  it('still throws a manifest that parses but breaks its schema', async () => {
    const dir = repo({ '.swarmloop.json': manifest({ ...SCREENS, pages: 'home' }) });
    await expect(repositoryScreens(dir)).rejects.toThrow('.swarmloop.json');
  });

  it('names no screens, with no git read, for a folder that is not a repository and whose manifest names none', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'swarmloop-plain-'));
    dirs.push(dir);
    writeFileSync(join(dir, '.swarmloop.json'), JSON.stringify({ version: 1, image: 'node:22' }));
    expect(await repositoryScreens(dir)).toBeNull();
  });
});
