import { mkdtempSync, readFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { AppConfig } from '../../config/env/env';
import type { EnvironmentConfig } from '../../environment/image/manifest-types';
import { testEnv } from '../../config/env/env.spec-helpers';
import { FakeScreenCapture } from './fake-screen-capture';

const environment: EnvironmentConfig = {
  source: '.swarmloop.json',
  cache: [],
  checks: [],
  screens: {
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
        paths: ['src/'],
      },
    ],
  },
};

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
    const folder = join(root, 'data', 'agent-state', 'run-1', 'images', 'checks', '1');
    expect(size(join(folder, 'home-20x10.png'))).toEqual([20, 10]);
    expect(size(join(folder, 'home-8x16.png'))).toEqual([8, 16]);
    expect(capture.pageCalls).toEqual([input]);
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
