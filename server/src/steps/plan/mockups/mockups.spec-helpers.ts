import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { AppConfig } from '../../../config/env/env';
import { testEnv } from '../../../config/env/env.spec-helpers';
import type { EnvironmentConfig } from '../../../environment/image/manifest-types';
import { FakeScreenCapture } from '../../../testing/fakes/fake-screen-capture';
import type { MockupRender } from './draw';

export const SCREENS_ENVIRONMENT: EnvironmentConfig = {
  source: '.swarmloop.json',
  cache: [],
  checks: [],
  screens: {
    serve: 'npm start',
    url: 'http://localhost:3000',
    pages: [
      { name: 'overview', path: '/', sizes: [{ width: 20, height: 10 }], paths: ['dashboard/overview'] },
      { name: 'settings', path: '/settings', sizes: [{ width: 20, height: 10 }], paths: ['dashboard/settings'] },
    ],
  },
  design: { rules: 'DESIGN.md', approval: 'person', mockups: 'design/mockups/' },
};

/** A render of one visit against a temporary worktree and the fake renderer; `remove` deletes the folder. */
export function mockupRenderIn(): {
  render: MockupRender;
  capture: FakeScreenCapture;
  root: string;
  remove: () => void;
} {
  const root = mkdtempSync(join(tmpdir(), 'swarmloop-mockups-'));
  const tree = join(root, 'worktree');
  const capture = new FakeScreenCapture(new AppConfig(testEnv({ SWARMLOOP_ROOT: root })));
  const render = { capture, key: 'PROJ-1', round: '7', environment: SCREENS_ENVIRONMENT, tree };
  return { render, capture, root, remove: () => rmSync(root, { recursive: true, force: true }) };
}
