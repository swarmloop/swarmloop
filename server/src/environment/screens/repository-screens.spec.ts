import { rmSync } from 'fs';
import { commitFiles, makeRepo } from '../../git/repo.spec-helpers';
import { repositoryScreens } from './repository-screens';

const dirs: string[] = [];

function repo(files: Record<string, string>): string {
  const dir = makeRepo(files);
  dirs.push(dir);
  return dir;
}

const SCREENS = {
  serve: 'npm start',
  url: 'http://localhost:3000',
  pages: [{ name: 'home', path: '/', sizes: [{ width: 1440, height: 900 }] }],
};

afterAll(() => dirs.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

describe('repositoryScreens', () => {
  it('names the pages of a committed manifest that parses', async () => {
    const dir = repo({ '.swarmloop.json': JSON.stringify({ version: 1, image: 'node:22', screens: SCREENS }) });
    expect(await repositoryScreens(dir)).toMatchObject({ pages: ['home'] });
  });

  it('names no screens for a committed manifest that does not parse, so an agent can still start', async () => {
    const dir = repo({ '.swarmloop.json': '<<<<<<< HEAD\n{"version": 1, "screens": {}}\n=======\n>>>>>>> main\n' });
    expect(await repositoryScreens(dir)).toBeNull();
  });

  it('names the screens of the newest commit whose manifest parses, when the head commit breaks the file', async () => {
    const dir = repo({ '.swarmloop.json': JSON.stringify({ version: 1, image: 'node:22', screens: SCREENS }) });
    commitFiles(dir, { '.swarmloop.json': '{"version": 1,\n' });
    expect(await repositoryScreens(dir)).toMatchObject({ pages: ['home'] });
  });

  it('still throws a manifest that parses but breaks its schema', async () => {
    const dir = repo({
      '.swarmloop.json': JSON.stringify({ version: 1, image: 'node:22', screens: { ...SCREENS, pages: 'home' } }),
    });
    await expect(repositoryScreens(dir)).rejects.toThrow('.swarmloop.json');
  });
});
