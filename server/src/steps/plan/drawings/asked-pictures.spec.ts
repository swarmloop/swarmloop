import type { PlanChatEntry } from '../../../contract/backlog/plan-chat';
import type { RunImageView } from '../../../contract/documents/run-files';
import type { DrawnPicture } from './draw';
import { drawingsToAsk, lastAskedDrawings } from './asked-pictures';

const render = (screen: string, round: string): RunImageView => ({
  step: 'plan',
  round,
  kind: 'drawing',
  screen,
  width: 1440,
  height: 900,
  scheme: 'light',
  path: `/files/RUN-1/images/plan/${round}/drawing-${screen}-1440x900-light.png`,
});

const picture = (page: string, round: string, state?: string): DrawnPicture => ({
  drawing: { page, ...(state ? { state } : {}), html: '<p>' },
  images: [render(state ? `${page}--${state}` : page, round)],
});

/** A plan chat whose asks showed the given pictures, one ask for each list. */
function askedLog(...shown: DrawnPicture[][]) {
  const entries: PlanChatEntry[] = shown.map((pictures, index) => ({
    key: `up-${index}`,
    role: 'planner',
    kind: 'question',
    from: 'plan',
    text: 'Do you approve?',
    at: '2026-01-01T00:00:00.000Z',
    state: 'taken',
    attachments: pictures.flatMap(({ images }) =>
      images.map((image) => ({ id: image.path, name: image.path, size: 1, path: image.path })),
    ),
  }));
  return { entries, revisions: [] };
}

describe('drawingsToAsk', () => {
  it("asks the visit's drawings, then a stored drawing no ask showed", () => {
    const drawn = [picture('home', '2')];
    const kept = picture('settings', '1');
    expect(drawingsToAsk(drawn, [...drawn, kept], askedLog())).toEqual([...drawn, kept]);
  });

  it('leaves out a drawing whose renders an ask already showed', () => {
    const shown = picture('settings', '1');
    const unshown = picture('menu', '1', 'open');
    expect(drawingsToAsk([], [shown, unshown], askedLog([shown]))).toEqual([unshown]);
  });

  it('asks a drawing again when its newest renders are new, and never twice when the visit drew it', () => {
    const before = picture('home', '1');
    const redrawn = picture('home', '2');
    expect(drawingsToAsk([], [redrawn], askedLog([before]))).toEqual([redrawn]);
    expect(drawingsToAsk([redrawn], [redrawn], askedLog())).toEqual([redrawn]);
  });
});

describe('lastAskedDrawings', () => {
  it('gives the drawings of the last ask with their newest renders, and none without an ask', () => {
    const early = picture('home', '1');
    const last = picture('settings', '1');
    const redrawn = picture('settings', '2');
    const approvable = [early, redrawn];
    const images = [...early.images, ...last.images];
    expect(lastAskedDrawings(approvable, images, askedLog([early], [last]))).toEqual([redrawn]);
    expect(lastAskedDrawings(approvable, images, askedLog())).toEqual([]);
  });

  it('leaves out a drawing that can no longer be approved, and reads a Now screenshot as no drawing', () => {
    const shown = picture('home', '1');
    const now: RunImageView = { ...render('home', 'baseline'), kind: 'screenshot' };
    const log = askedLog([{ drawing: shown.drawing, images: [...shown.images, now] }]);
    expect(lastAskedDrawings([], [...shown.images, now], log)).toEqual([]);
    expect(lastAskedDrawings([shown], [...shown.images, now], log)).toEqual([shown]);
  });
});
