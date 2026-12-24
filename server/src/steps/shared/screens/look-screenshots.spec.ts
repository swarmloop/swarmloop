import { mkdirSync, mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { AppConfig } from '../../../config/env/env';
import { testEnv } from '../../../config/env/env.spec-helpers';
import { checkFilesDir, imagesDir } from '../../../history/files/run-paths';
import { pageScreenshotPath, stateScreenshotPath } from './look-screenshots';

const KEY = 'PROJ-1';
const LOOK = { page: 'backlogs', state: 'switch-open', width: 1440, height: 900, scheme: 'dark' as const };
const STATE = 'looks/backlogs/switch-open-1440x900-dark.png';
const SIZE = { page: 'backlogs', width: 1440, height: 900, scheme: 'light' as const };
const PAGE = 'backlogs-1440x900-light.png';

function setup() {
  const config = new AppConfig(testEnv({ SWARMLOOP_ROOT: mkdtempSync(join(tmpdir(), 'swarmloop-shots-')) }));
  const put = (path: string) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, 'png');
  };
  return { config, put, attempts: checkFilesDir(config, KEY), rounds: join(imagesDir(config, KEY), 'checks') };
}

describe('stateScreenshotPath', () => {
  it('reads only the newest numeric attempt of the check files', async () => {
    const { config, put, attempts } = setup();
    put(join(attempts, '1', 'web', '1', STATE));
    put(join(attempts, '2', 'web', '1', 'looks/other/other-390x844-light.png'));
    expect(await stateScreenshotPath(config, KEY, LOOK)).toBeNull();
    put(join(attempts, '2', 'web', '1', STATE));
    expect(await stateScreenshotPath(config, KEY, LOOK)).toBe(`/work/brief/images/check-files/2/web/1/${STATE}`);
  });

  it('finds the file under a second repository, with the repository folder name as it sits on disk', async () => {
    const { config, put, attempts } = setup();
    put(join(attempts, '1', 'a%2Fapi', '1', 'looks/other/other-390x844-light.png'));
    put(join(attempts, '1', 'b%2Fweb', '1', STATE));
    expect(await stateScreenshotPath(config, KEY, LOOK)).toBe(`/work/brief/images/check-files/1/b%2Fweb/1/${STATE}`);
  });

  it('finds the file under a second command folder of the repository', async () => {
    const { config, put, attempts } = setup();
    put(join(attempts, '1', 'web', '1', 'looks/other/other-390x844-light.png'));
    put(join(attempts, '1', 'web', '2', STATE));
    expect(await stateScreenshotPath(config, KEY, LOOK)).toBe(`/work/brief/images/check-files/1/web/2/${STATE}`);
  });

  it('gives null for a missing file and for a run with no check files', async () => {
    const { config, put, attempts } = setup();
    expect(await stateScreenshotPath(config, KEY, LOOK)).toBeNull();
    put(join(attempts, '1', 'web', '1', 'looks/other/other-390x844-light.png'));
    expect(await stateScreenshotPath(config, KEY, LOOK)).toBeNull();
  });
});

describe('pageScreenshotPath', () => {
  it('reads the page screenshot of the newest checks round', async () => {
    const { config, put, rounds } = setup();
    put(join(rounds, '1', PAGE));
    expect(await pageScreenshotPath(config, KEY, SIZE)).toBe(`/work/brief/images/checks/1/${PAGE}`);
    put(join(rounds, '2', 'other-390x844-light.png'));
    expect(await pageScreenshotPath(config, KEY, SIZE)).toBeNull();
    put(join(rounds, '2', PAGE));
    expect(await pageScreenshotPath(config, KEY, SIZE)).toBe(`/work/brief/images/checks/2/${PAGE}`);
  });

  it('gives null when the run has no checks round', async () => {
    const { config } = setup();
    expect(await pageScreenshotPath(config, KEY, SIZE)).toBeNull();
  });
});
