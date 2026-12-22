import { mkdirSync, mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { AppConfig } from '../../../config/env/env';
import { testEnv } from '../../../config/env/env.spec-helpers';
import { checkFilesDir, imagesDir } from '../../../history/files/run-paths';
import { lookLabel, pairedLooks } from './look-pairs';

const KEY = 'PROJ-1';
const PICTURE = '/work/brief/attachments/overview.png';

function setup() {
  const config = new AppConfig(testEnv({ SWARMLOOP_ROOT: mkdtempSync(join(tmpdir(), 'swarmloop-pairs-')) }));
  const put = (path: string) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, 'png');
  };
  return { config, put, rounds: join(imagesDir(config, KEY), 'checks'), attempts: checkFilesDir(config, KEY) };
}

describe('pairedLooks', () => {
  it('holds a page render against its screenshot in the newest checks round, or null when that round lacks it', async () => {
    const { config, put, rounds } = setup();
    const look = (path: string) => [
      { page: 'overview', renders: [{ width: 1440, height: 900, scheme: 'light' as const, path }] },
    ];
    put(join(rounds, '1', 'overview-1440x900-light.png'));
    expect((await pairedLooks(config, KEY, look(PICTURE)))[0]?.renders[0]?.screenshot).toBe(
      '/work/brief/images/checks/1/overview-1440x900-light.png',
    );
    put(join(rounds, '2', 'other-1440x900-light.png'));
    expect((await pairedLooks(config, KEY, look(PICTURE)))[0]?.renders[0]?.screenshot).toBeNull();
  });

  it('holds a state render against the state screenshot of the check files, and not the page screenshot', async () => {
    const { config, put, rounds, attempts } = setup();
    put(join(rounds, '1', 'overview-1440x900-light.png'));
    const state = [
      {
        page: 'overview',
        renders: [{ width: 1440, height: 900, scheme: 'light' as const, state: 'menu', path: PICTURE }],
      },
    ];
    expect((await pairedLooks(config, KEY, state))[0]?.renders[0]?.screenshot).toBeNull();
    put(join(attempts, '1', 'web', '1', 'looks/overview/menu-1440x900-light.png'));
    expect((await pairedLooks(config, KEY, state))[0]?.renders[0]?.screenshot).toBe(
      '/work/brief/images/check-files/1/web/1/looks/overview/menu-1440x900-light.png',
    );
  });

  it('pairs a person’s picture, which carries the first size of its page, with the page screenshot at that size', async () => {
    const { config, put, rounds } = setup();
    put(join(rounds, '1', 'overview-1440x900-light.png'));
    const person = [
      {
        page: 'overview',
        pictures: [PICTURE],
        renders: [{ width: 1440, height: 900, scheme: 'light' as const, path: PICTURE }],
      },
    ];
    const [look] = await pairedLooks(config, KEY, person);
    expect(look?.renders[0]?.screenshot).toBe('/work/brief/images/checks/1/overview-1440x900-light.png');
    expect(look?.pictures).toEqual([PICTURE]);
  });
});

describe('lookLabel', () => {
  it('names the page, the size and the scheme of a page render', () => {
    expect(lookLabel('overview', { width: 1440, height: 900, scheme: 'dark', path: PICTURE })).toBe(
      'overview, 1440x900, dark',
    );
  });

  it('names the state between the page and the size of a state render', () => {
    expect(lookLabel('overview', { width: 390, height: 844, scheme: 'light', state: 'menu', path: PICTURE })).toBe(
      'overview, menu, 390x844, light',
    );
  });
});
