import { mkdirSync, mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { AppConfig } from '../../config/env/env';
import { testEnv } from '../../config/env/env.spec-helpers';
import { imagesDir } from '../../history/files/run-paths';
import { screensSection, withoutScreens, withScreens } from './screens-section';

function setup(publicUrl = 'https://swarm.example/') {
  const config = new AppConfig(
    testEnv({ SWARMLOOP_ROOT: mkdtempSync(join(tmpdir(), 'screens-section-')), SWARMLOOP_PUBLIC_URL: publicUrl }),
  );
  const put = (path: string): void => {
    const file = join(imagesDir(config, 'proj-1'), path);
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, 'x');
  };
  return { config, put };
}

describe('screensSection', () => {
  it('links each image of the run, in plain words, under the public address', async () => {
    const { config, put } = setup();
    put('checks/2/home-1440x900-dark.png');
    put('plan/1/drawing-home-390x844-light.png');
    put('plan/1/mockup-home-390x844-light.png');
    const section = await screensSection(config, 'proj-1');
    expect(section).toBe(
      [
        '<!-- swarmloop:screens -->',
        '## Screens',
        '',
        'Pictures of this change, from the run:',
        '- [Screenshot of home, 1440 × 900, dark (checks, round 2)](https://swarm.example/swarmloop-api/files/proj-1/images/checks/2/home-1440x900-dark.png)',
        '- [Drawing of home, 390 × 844, light (plan, round 1)](https://swarm.example/swarmloop-api/files/proj-1/images/plan/1/drawing-home-390x844-light.png)',
        '- [Mockup of home, 390 × 844, light (plan, round 1)](https://swarm.example/swarmloop-api/files/proj-1/images/plan/1/mockup-home-390x844-light.png)',
        '<!-- /swarmloop:screens -->',
      ].join('\n'),
    );
  });

  it('has no section when the run has no images', async () => {
    const { config } = setup();
    expect(await screensSection(config, 'proj-1')).toBe('');
  });

  it('puts no address in front of the path when the public address is empty', async () => {
    const { config, put } = setup('');
    put('checks/1/home-1x1.png');
    expect(await screensSection(config, 'proj-1')).toContain(
      '(/swarmloop-api/files/proj-1/images/checks/1/home-1x1.png)',
    );
  });
});

describe('the section in a body', () => {
  const section = '<!-- swarmloop:screens -->\nS\n<!-- /swarmloop:screens -->';

  it('goes last, and a body without it is left as it is', () => {
    expect(withScreens('body', section)).toBe(`body\n\n${section}`);
    expect(withScreens('body\n', '')).toBe('body\n');
  });

  it('is taken out wherever it stands', () => {
    expect(withoutScreens(`body\n\n${section}`)).toBe('body');
    expect(withoutScreens(`body\n\n${section}\n\nnote`)).toBe('body\n\nnote');
    expect(withoutScreens('body\n')).toBe('body\n');
  });
});
