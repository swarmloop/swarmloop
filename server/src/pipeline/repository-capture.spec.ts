import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { AppConfig } from '../config/env/env';
import { testEnv } from '../config/env/env.spec-helpers';
import { sharedRepo } from '../environment/project/repo.spec-helpers';
import { FakeScreenCapture } from '../testing/fakes/fake-screen-capture';
import { RepositoryCapture } from './repository-capture';

const page = (name: string) => ({ name, path: `/${name}`, sizes: [{ width: 20, height: 10 }], paths: ['src/'] });
const manifest = (pages: string[]) =>
  JSON.stringify({
    version: 1,
    image: 'node:22',
    screens: { serve: 'npm start', url: 'http://localhost:3000', pages: pages.map(page) },
  });

let root = '';

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'swarmloop-repository-capture-'));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function setup() {
  const fake = new FakeScreenCapture(new AppConfig(testEnv({ SWARMLOOP_ROOT: root })));
  return { fake, captures: new RepositoryCapture(fake) };
}

describe('RepositoryCapture', () => {
  it('captures every page the repository names, with no run', async () => {
    const { fake, captures } = setup();
    const path = sharedRepo({ '.swarmloop.json': manifest(['home', 'detail']) });
    const result = await captures.capturePages(path);
    expect(result.ok).toBe(true);
    expect(result.images.map((image) => image.screen)).toEqual(['home', 'detail']);
    expect(fake.pageCalls[0]).toMatchObject({ tree: path, detached: true, step: 'checks', round: '1' });
  });

  it('captures only the pages asked for', async () => {
    const { captures } = setup();
    const path = sharedRepo({ '.swarmloop.json': manifest(['home', 'detail']) });
    const result = await captures.capturePages(path, ['detail']);
    expect(result.images.map((image) => image.screen)).toEqual(['detail']);
  });

  it('says that a repository without screens names none, and calls no renderer', async () => {
    const { fake, captures } = setup();
    const path = sharedRepo({ '.swarmloop.json': JSON.stringify({ version: 1, image: 'node:22' }) });
    const result = await captures.capturePages(path);
    expect(result).toMatchObject({ ok: false, images: [] });
    expect(result.log).toContain('the repository names no screens');
    expect(fake.pageCalls).toEqual([]);
  });
});
