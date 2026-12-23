import { mkdtempSync, readFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { AppConfig } from '../../config/env/env';
import type { EnvironmentConfig, ScreensConfig } from '../../environment/image/manifest-types';
import { testEnv } from '../../config/env/env.spec-helpers';
import { FakeScreenCapture } from './fake-screen-capture';

const screens: ScreensConfig = {
  serve: 'x',
  url: 'http://localhost:1',
  pages: [
    {
      name: 'home',
      path: '/',
      sizes: [
        { width: 20, height: 10 },
        { width: 8, height: 16 },
      ],
    },
  ],
};
const environment: EnvironmentConfig = { source: '.swarmloop.json', cache: [], checks: [], screens };

let root = '';
let capture: FakeScreenCapture;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'swarmloop-capture-'));
  capture = new FakeScreenCapture(new AppConfig(testEnv({ SWARMLOOP_ROOT: root })));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function size(file: string): [number, number] {
  const bytes = readFileSync(file);
  return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
}

describe('FakeScreenCapture', () => {
  it('writes a PNG of each size of the asked pages and records the call', async () => {
    const input = { key: 'run-1', step: 'checks', round: '1', environment, tree: '/t', pages: ['home'] };
    const result = await capture.capturePages(input);
    expect(result.ok).toBe(true);
    expect(result.images.map((image) => [image.screen, image.width, image.height, image.kind])).toEqual([
      ['home', 20, 10, 'screenshot'],
      ['home', 8, 16, 'screenshot'],
    ]);
    const folder = join(root, 'data', 'runs', 'run-1', 'images', 'checks', '1');
    expect(size(join(folder, 'home-20x10-light.png'))).toEqual([20, 10]);
    expect(size(join(folder, 'home-8x16-light.png'))).toEqual([8, 16]);
    expect(capture.pageCalls).toEqual([input]);
  });

  it('writes each size once in each scheme the screens name, with the scheme in the name and on the image', async () => {
    const both: EnvironmentConfig = { ...environment, screens: { ...screens, schemes: ['light', 'dark'] } };
    const result = await capture.capturePages({
      key: 'run-1',
      step: 'checks',
      round: '1',
      environment: both,
      tree: '/t',
      pages: ['home'],
    });
    expect(result.images.map((image) => [image.width, image.scheme])).toEqual([
      [20, 'light'],
      [20, 'dark'],
      [8, 'light'],
      [8, 'dark'],
    ]);
    const folder = join(root, 'data', 'runs', 'run-1', 'images', 'checks', '1');
    expect(size(join(folder, 'home-20x10-dark.png'))).toEqual([20, 10]);
  });

  it('renders a mockup at the default sizes for a screen without a page', async () => {
    const result = await capture.renderMockup({
      key: 'run-1',
      step: 'plan',
      round: '1',
      environment,
      tree: '/t',
      screen: 'new',
      html: 'design/mockups/new.html',
      kind: 'mockup',
    });
    expect(result.images.map((image) => [image.width, image.height, image.kind])).toEqual([
      [1440, 900, 'mockup'],
      [390, 844, 'mockup'],
    ]);
    expect(capture.mockupCalls).toHaveLength(1);
  });

  it('writes a drawing at each size and scheme of its page, named for its file stem, and records the call', async () => {
    const both: EnvironmentConfig = { ...environment, screens: { ...screens, schemes: ['light', 'dark'] } };
    const input = {
      key: 'run-1',
      step: 'plan',
      round: '1',
      environment: both,
      tree: '/t',
      page: 'home',
      name: 'home--tab',
      htmlFile: '/t/design/home--tab.html',
    };
    const result = await capture.renderDrawing(input);
    expect(result.images.map((image) => [image.kind, image.screen, image.width, image.scheme])).toEqual([
      ['drawing', 'home--tab', 20, 'light'],
      ['drawing', 'home--tab', 20, 'dark'],
      ['drawing', 'home--tab', 8, 'light'],
      ['drawing', 'home--tab', 8, 'dark'],
    ]);
    const folder = join(root, 'data', 'runs', 'run-1', 'images', 'plan', '1');
    expect(size(join(folder, 'drawing-home--tab-8x16-dark.png'))).toEqual([8, 16]);
    expect(capture.drawingCalls).toEqual([input]);
  });

  it('writes a drawing of a page the screens lack at the default sizes', async () => {
    const result = await capture.renderDrawing({
      key: 'run-1',
      step: 'plan',
      round: '1',
      environment,
      tree: '/t',
      page: 'new',
      name: 'new',
      htmlFile: '/t/design/new.html',
    });
    expect(result.images.map((image) => [image.screen, image.width, image.height])).toEqual([
      ['new', 1440, 900],
      ['new', 390, 844],
    ]);
  });

  it('answers a failed drawing with the log it was given', async () => {
    capture.failWith = 'font Plex did not load';
    const result = await capture.renderDrawing({
      key: 'run-1',
      step: 'plan',
      round: '1',
      environment,
      tree: '/t',
      page: 'home',
      name: 'home',
      htmlFile: '/t/design/home.html',
    });
    expect(result).toEqual({ ok: false, images: [], log: 'font Plex did not load' });
  });

  it('answers a failed capture with the log it was given', async () => {
    capture.failWith = 'font Plex did not load';
    const result = await capture.capturePages({
      key: 'run-1',
      step: 'checks',
      round: '1',
      environment,
      tree: '/t',
      pages: ['home'],
    });
    expect(result).toEqual({ ok: false, images: [], log: 'font Plex did not load' });
  });
});
