import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { imagesDir } from '../../../history/files/run-paths';
import { drawingRenderIn } from './drawings.spec-helpers';
import { drawingErrors, drawPictures, latestDrawings } from './draw';

const HTML = '<main><h1>Overview</h1></main>';
const PLAN_WITH_SCREENS = { plan: ['add the page - files: .swarmloop.json - proof: overview.spec.ts'], tasks: [] };

describe('drawingErrors', () => {
  it('passes a drawing of a page the brief asks to draw', () => {
    expect(drawingErrors({ drawings: [{ page: 'overview', html: HTML }] }, ['overview'])).toEqual([]);
  });

  it('refuses a drawing of a page that is not in the pages to draw, which keeps out a picture already given', () => {
    const errors = drawingErrors({ drawings: [{ page: 'settings', html: HTML }] }, ['overview']);
    expect(errors).toEqual([expect.stringContaining('"settings"')]);
    expect(errors[0]).toContain('The pages that may be drawn are: overview.');
  });

  it('passes a page the brief names that the screens lack, since the plan may add it', () => {
    expect(drawingErrors({ drawings: [{ page: 'runs', html: HTML }] }, ['runs'])).toEqual([]);
  });

  it('refuses a page with an approved picture, even one the screens lack when an item lists .swarmloop.json', () => {
    const result = { ...PLAN_WITH_SCREENS, drawings: [{ page: 'runs', html: HTML }] };
    expect(drawingErrors(result, ['overview'])).toHaveLength(1);
  });

  it('refuses a page the brief does not name, even when an item lists .swarmloop.json', () => {
    const result = { ...PLAN_WITH_SCREENS, drawings: [{ page: 'settings', html: HTML }] };
    expect(drawingErrors(result, ['overview'])).toHaveLength(1);
  });

  it('refuses a drawing of a checked page that the same result names as an approved look of its own', () => {
    const look = { page: 'overview', picture: '/work/brief/attachments/look.png', scheme: 'light' as const };
    const result = { drawings: [{ page: 'overview', html: HTML }], approvedLooks: [look] };
    expect(drawingErrors(result, ['overview'])).toEqual([expect.stringContaining('"overview"')]);
  });

  it('refuses nothing for a result with no drawings', () => {
    expect(drawingErrors({}, [])).toEqual([]);
  });
});

describe('latestDrawings', () => {
  it('keeps the last drawing of each page and state, and keeps a page and its state apart', () => {
    const latest = latestDrawings([
      { page: 'overview', html: 'first' },
      { page: 'overview', state: 'menu', html: 'menu' },
      { page: 'overview', html: 'second' },
    ]);
    expect(latest).toEqual([
      { page: 'overview', state: 'menu', html: 'menu' },
      { page: 'overview', html: 'second' },
    ]);
  });
});

describe('drawPictures', () => {
  it('writes the HTML to the run images folder beside its renders, renders it and never writes the worktree', async () => {
    const { render, capture, config, remove } = drawingRenderIn();
    try {
      const { drawn, errors } = await drawPictures(render, [{ page: 'overview', html: HTML }]);
      const htmlFile = join(imagesDir(config, 'PROJ-1'), 'plan/7/overview.html');
      expect(readFileSync(htmlFile, 'utf8')).toBe(HTML);
      expect(existsSync(render.tree)).toBe(false);
      expect(capture.drawingCalls).toEqual([
        expect.objectContaining({ step: 'plan', round: '7', page: 'overview', name: 'overview', htmlFile }),
      ]);
      expect(errors).toEqual([]);
      expect(drawn).toEqual([{ drawing: { page: 'overview', html: HTML }, images: expect.any(Array) }]);
      expect(drawn[0].images.length).toBeGreaterThan(0);
    } finally {
      remove();
    }
  });

  it('names a state drawing by its page and state', async () => {
    const { render, capture, remove } = drawingRenderIn();
    try {
      await drawPictures(render, [{ page: 'overview', state: 'menu', html: HTML }]);
      expect(capture.drawingCalls).toEqual([expect.objectContaining({ page: 'overview', name: 'overview--menu' })]);
    } finally {
      remove();
    }
  });

  it('turns a failed render into an error line with its log, and draws nothing', async () => {
    const { render, capture, remove } = drawingRenderIn();
    try {
      capture.failWith = 'the scene is still loading';
      const { drawn, errors } = await drawPictures(render, [{ page: 'overview', state: 'menu', html: HTML }]);
      expect(drawn).toEqual([]);
      expect(errors).toEqual([expect.stringContaining('"overview", state "menu"')]);
      expect(errors[0]).toContain('the scene is still loading');
      expect(errors[0]).toContain('aria-busy="true"');
    } finally {
      remove();
    }
  });

  it('refuses a drawing whose path goes through a symbolic link, and writes nothing through it', async () => {
    const { render, capture, config, remove } = drawingRenderIn();
    const outside = mkdtempSync(join(tmpdir(), 'swarmloop-drawings-outside-'));
    try {
      mkdirSync(join(imagesDir(config, 'PROJ-1'), 'plan'), { recursive: true });
      symlinkSync(outside, join(imagesDir(config, 'PROJ-1'), 'plan', '7'));
      const { drawn, errors } = await drawPictures(render, [{ page: 'overview', html: HTML }]);
      expect(drawn).toEqual([]);
      expect(errors).toEqual([expect.stringContaining('symbolic link')]);
      expect(capture.drawingCalls).toEqual([]);
      expect(existsSync(join(outside, 'overview.html'))).toBe(false);
    } finally {
      remove();
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('lets an error the capture throws reach the caller, so the step waits', async () => {
    const { render, capture, remove } = drawingRenderIn();
    try {
      capture.renderDrawing = () => Promise.reject(new Error('renderer unreachable'));
      await expect(drawPictures(render, [{ page: 'overview', html: HTML }])).rejects.toThrow('renderer unreachable');
    } finally {
      remove();
    }
  });

  it('makes no call for an empty list', async () => {
    const { render, capture, remove } = drawingRenderIn();
    try {
      expect(await drawPictures(render, [])).toEqual({ drawn: [], errors: [] });
      expect(capture.drawingCalls).toEqual([]);
    } finally {
      remove();
    }
  });
});
