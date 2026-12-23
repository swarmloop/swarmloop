import { captureBaseline } from './baseline';
import { drawingRenderIn } from './drawings.spec-helpers';

const OVERVIEW = [
  '/work/brief/images/plan/7/overview-20x10-light.png',
  '/work/brief/images/plan/7/overview-20x10-dark.png',
  '/work/brief/images/plan/7/overview-390x844-light.png',
  '/work/brief/images/plan/7/overview-390x844-dark.png',
];

describe('captureBaseline', () => {
  it('captures an existing page once through capturePages in every size and scheme, and names its paths', async () => {
    const { render, capture, remove } = drawingRenderIn();
    try {
      const { paths, failure } = await captureBaseline(render, ['overview', 'settings']);
      expect(failure).toBeNull();
      expect(capture.pageCalls).toEqual([
        expect.objectContaining({ step: 'plan', round: '7', pages: ['overview', 'settings'] }),
      ]);
      expect([...paths].sort()).toEqual(
        [
          ...OVERVIEW,
          '/work/brief/images/plan/7/settings-20x10-light.png',
          '/work/brief/images/plan/7/settings-20x10-dark.png',
        ].sort(),
      );
    } finally {
      remove();
    }
  });

  it('makes no second capture in the same round and returns the same paths', async () => {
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

  it('captures again in a new round', async () => {
    const { render, capture, remove } = drawingRenderIn();
    try {
      await captureBaseline(render, ['overview']);
      const next = await captureBaseline({ ...render, round: '8' }, ['overview']);
      expect(capture.pageCalls).toHaveLength(2);
      expect(next.paths).toEqual(expect.arrayContaining(OVERVIEW.map((path) => path.replace('/7/', '/8/'))));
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
