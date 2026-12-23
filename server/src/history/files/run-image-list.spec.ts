import { mkdirSync, mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { AppConfig } from '../../config/env/env';
import { testEnv } from '../../config/env/env.spec-helpers';
import { listRunImages } from './run-image-list';
import { imagesDir } from './run-paths';

function setup() {
  const config = new AppConfig(testEnv({ SWARMLOOP_ROOT: mkdtempSync(join(tmpdir(), 'run-image-list-')) }));
  const put = (key: string, path: string): void => {
    const file = join(imagesDir(config, key), path);
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, 'x');
  };
  return { config, put };
}

describe('listRunImages', () => {
  it('lists nothing under check-files', async () => {
    const { config, put } = setup();
    put('run-1', 'check-files/1/web/0/home-100x200.png');
    put('run-1', 'check-files/1/web/0/run.webm');
    put('run-1', 'checks/1/overview-390x844.png');
    expect((await listRunImages(config, 'run-1')).map((image) => image.screen)).toEqual(['overview']);
  });

  it('lists the pictures with their kind, step, round, screen, size, scheme and route, in order', async () => {
    const { config, put } = setup();
    put('run-1', 'checks/2/overview-1440x900-light.png');
    put('run-1', 'checks/2/overview-1440x900-dark.png');
    put('run-1', 'plan/1/drawing-home--tab-390x844-dark.png');
    put('run-1', 'plan/1/mockup-overview-390x844-light.png');
    put('run-1', 'plan/1/reference-sign in-390x844-dark.png');
    expect(await listRunImages(config, 'run-1')).toEqual([
      {
        step: 'checks',
        round: '2',
        kind: 'screenshot',
        screen: 'overview',
        width: 1440,
        height: 900,
        scheme: 'dark',
        path: '/files/run-1/images/checks/2/overview-1440x900-dark.png',
      },
      {
        step: 'checks',
        round: '2',
        kind: 'screenshot',
        screen: 'overview',
        width: 1440,
        height: 900,
        scheme: 'light',
        path: '/files/run-1/images/checks/2/overview-1440x900-light.png',
      },
      {
        step: 'plan',
        round: '1',
        kind: 'drawing',
        screen: 'home--tab',
        width: 390,
        height: 844,
        scheme: 'dark',
        path: '/files/run-1/images/plan/1/drawing-home--tab-390x844-dark.png',
      },
      {
        step: 'plan',
        round: '1',
        kind: 'mockup',
        screen: 'overview',
        width: 390,
        height: 844,
        scheme: 'light',
        path: '/files/run-1/images/plan/1/mockup-overview-390x844-light.png',
      },
      {
        step: 'plan',
        round: '1',
        kind: 'reference',
        screen: 'sign in',
        width: 390,
        height: 844,
        scheme: 'dark',
        path: '/files/run-1/images/plan/1/reference-sign%20in-390x844-dark.png',
      },
    ]);
  });

  it('reads a name without a scheme, from an older run, as a light picture', async () => {
    const { config, put } = setup();
    put('run-1', 'checks/1/overview-1440x900.png');
    expect(await listRunImages(config, 'run-1')).toMatchObject([{ screen: 'overview', width: 1440, scheme: 'light' }]);
  });

  it('ignores files that are not pictures and answers an empty list for a missing folder', async () => {
    const { config, put } = setup();
    put('run-2', 'checks/1/log.txt');
    put('run-2', 'checks/1/notes.png');
    put('run-2', 'stray-1x1.png');
    expect(await listRunImages(config, 'run-2')).toEqual([]);
    expect(await listRunImages(config, 'run-3')).toEqual([]);
  });
});
