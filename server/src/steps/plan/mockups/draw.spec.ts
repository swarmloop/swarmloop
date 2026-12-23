import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { join } from 'path';
import { SwarmloopError } from '../../../core/errors/swarmloop-error';
import { ERROR_CODES } from '../../../contract/reasons/error-codes';
import { imagesDir } from '../../../history/files/run-paths';
import { AppConfig } from '../../../config/env/env';
import { testEnv } from '../../../config/env/env.spec-helpers';
import { drawMockups } from './draw';
import { mockupRenderIn } from './mockups.spec-helpers';

const MOCKUP = { screen: 'overview', change: 'new' as const, html: '<html><body>Overview</body></html>' };

describe('drawing the mockups of a plan', () => {
  const made = mockupRenderIn();
  beforeEach(() => {
    made.capture.mockupCalls.length = 0;
  });
  afterAll(made.remove);

  it('writes the page to the mockups folder and renders it as a mockup under the visit', async () => {
    const { drawn, errors } = await drawMockups(made.render, [MOCKUP]);
    expect(readFileSync(join(made.render.tree, 'design/mockups/overview.html'), 'utf8')).toBe(MOCKUP.html);
    expect(made.capture.mockupCalls).toEqual([
      expect.objectContaining({
        step: 'plan',
        round: '7',
        screen: 'overview',
        html: 'design/mockups/overview.html',
        kind: 'mockup',
      }),
    ]);
    expect(errors).toEqual([]);
    expect(drawn).toEqual([
      { mockup: MOCKUP, images: [expect.objectContaining({ kind: 'mockup', step: 'plan', round: '7' })] },
    ]);
    const config = new AppConfig(testEnv({ SWARMLOOP_ROOT: made.root }));
    expect(existsSync(join(imagesDir(config, 'PROJ-1'), 'plan', '7', 'mockup-overview-20x10-light.png'))).toBe(true);
  });

  it('gives the agent the log of a page that rendered and failed', async () => {
    made.capture.failWith = 'font "Plex" did not load';
    const { drawn, errors } = await drawMockups(made.render, [MOCKUP]);
    made.capture.failWith = null;
    expect(drawn).toEqual([]);
    expect(errors).toEqual([expect.stringContaining('font "Plex" did not load')]);
    expect(errors[0]).toContain('"overview"');
  });

  it('lets an unreachable renderer through, for the docker wait', async () => {
    const outage = new SwarmloopError('docker did not answer', { code: ERROR_CODES.DOCKER_UNAVAILABLE });
    const capture = {
      capturePages: jest.fn(),
      renderMockup: jest.fn().mockRejectedValue(outage),
      renderDrawing: jest.fn(),
    };
    await expect(drawMockups({ ...made.render, capture }, [MOCKUP])).rejects.toBe(outage);
  });

  it('removes the file of a mockup the plan names as removed and renders nothing', async () => {
    const path = join(made.render.tree, 'design/mockups/overview.html');
    mkdirSync(join(made.render.tree, 'design/mockups'), { recursive: true });
    writeFileSync(path, MOCKUP.html);
    const removed = { screen: 'overview', change: 'removed' as const };
    await expect(drawMockups(made.render, [removed])).resolves.toEqual({ drawn: [], errors: [] });
    expect(existsSync(path)).toBe(false);
    expect(made.capture.mockupCalls).toEqual([]);
    await expect(drawMockups(made.render, [removed])).resolves.toEqual({ drawn: [], errors: [] });
  });

  it('refuses to write through a symbolic link out of the worktree', async () => {
    const outside = join(made.root, 'outside');
    mkdirSync(outside, { recursive: true });
    rmSync(join(made.render.tree, 'design'), { recursive: true, force: true });
    mkdirSync(join(made.render.tree, 'design'), { recursive: true });
    symlinkSync(outside, join(made.render.tree, 'design/mockups'));
    const { drawn, errors } = await drawMockups(made.render, [MOCKUP]);
    expect(drawn).toEqual([]);
    expect(errors).toEqual([expect.stringContaining('symbolic link')]);
    expect(existsSync(join(outside, 'overview.html'))).toBe(false);
    expect(made.capture.mockupCalls).toEqual([]);
    writeFileSync(join(outside, 'overview.html'), MOCKUP.html);
    const refused = await drawMockups(made.render, [{ screen: 'overview', change: 'removed' }]);
    expect(refused.errors).toEqual([expect.stringContaining('symbolic link')]);
    expect(existsSync(join(outside, 'overview.html'))).toBe(true);
    rmSync(join(made.render.tree, 'design'), { recursive: true, force: true });
  });

  it('makes no call for a result without mockups', async () => {
    await expect(drawMockups(made.render, [])).resolves.toEqual({ drawn: [], errors: [] });
    expect(made.capture.mockupCalls).toEqual([]);
  });
});
