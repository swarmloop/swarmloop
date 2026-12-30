import { captureBaseline } from './baseline';
import { drawingRenderIn } from './drawings.spec-helpers';

const OVERVIEW = [
  '/work/brief/images/plan/baseline/overview-20x10-light.png',
  '/work/brief/images/plan/baseline/overview-20x10-dark.png',
  '/work/brief/images/plan/baseline/overview-390x844-light.png',
  '/work/brief/images/plan/baseline/overview-390x844-dark.png',
];

describe('captureBaseline', () => {
  it('captures an existing page once through capturePages in every size and scheme, and names its paths', async () => {
    const { render, capture, remove } = drawingRenderIn();
    try {
      const { paths, failure } = await captureBaseline(render, ['overview', 'settings']);
      expect(failure).toBeNull();
      expect(capture.pageCalls).toEqual([
        expect.objectContaining({ step: 'plan', round: 'baseline', pages: ['overview', 'settings'] }),
      ]);
      expect([...paths].sort()).toEqual(
        [
          ...OVERVIEW,
          '/work/brief/images/plan/baseline/settings-20x10-light.png',
          '/work/brief/images/plan/baseline/settings-20x10-dark.png',
        ].sort(),
      );
    } finally {
      remove();
    }
  });

  it('makes no second capture in the same visit and returns the same paths', async () => {
    const { render, capture, remove } = drawingRenderIn();
    try {
      const first = await captureBaseline(render, ['overview']);
      const second = await captureBaseline(render, ['overview']);
      expect(capture.pageCalls).toHaveLength(1);
      expect(second).toEqual(first);
      expect(second.paths).toEqual(expect.arrayContaining(OVERVIEW));
    } finally {
      remove();
    }
  });

  it('makes no capture in a later visit of the run, since the page as it is now does not change', async () => {
    const { render, capture, remove } = drawingRenderIn();
    try {
      const first = await captureBaseline(render, ['overview']);
      const later = await captureBaseline({ ...render, round: '8' }, ['overview']);
      expect(capture.pageCalls).toHaveLength(1);
      expect(later).toEqual(first);
    } finally {
      remove();
    }
  });

  it('gives no paths and makes no capture for a page the screens lack', async () => {
    const { render, capture, remove } = drawingRenderIn();
    try {
      expect(await captureBaseline(render, ['backlogs'])).toEqual({ paths: [], failure: null });
      expect(capture.pageCalls).toEqual([]);
    } finally {
      remove();
    }
  });

  it('captures the screens the plan visit read, with the version they were read from', async () => {
    const { render, capture, remove } = drawingRenderIn();
    try {
      const version = 'the tree as it is (1a2b3c4)';
      await captureBaseline({ ...render, version }, ['overview']);
      expect(capture.pageCalls[0]).toMatchObject({ version, environment: render.environment });
    } finally {
      remove();
    }
  });

  it('captures with the render environment and no version when the tree names no screens', async () => {
    const { render, capture, remove } = drawingRenderIn();
    try {
      await captureBaseline(render, ['overview']);
      expect(capture.pageCalls[0]?.version).toBeUndefined();
      expect(capture.pageCalls[0]?.environment).toBe(render.environment);
    } finally {
      remove();
    }
  });

  it('passes the answers the brief names to the capture', async () => {
    const { render, capture, remove } = drawingRenderIn();
    try {
      const named = [{ page: 'overview', method: 'GET', path: '/api/gone', status: 404 as const }];
      await captureBaseline({ ...render, named }, ['overview']);
      expect(capture.pageCalls[0]).toMatchObject({ named });
    } finally {
      remove();
    }
  });

  it('gives a line with the log when the capture failed', async () => {
    const { render, capture, remove } = drawingRenderIn();
    try {
      capture.failWith = 'the page answered 500';
      const { paths, failure } = await captureBaseline(render, ['overview']);
      expect(paths).toEqual([]);
      expect(failure).toContain('could not be captured');
      expect(failure).toContain('the page answered 500');
    } finally {
      remove();
    }
  });
});
