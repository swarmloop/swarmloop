import type { PlanChatEntry } from '../../../contract/backlog/plan-chat';
import type { RunImageView } from '../../../contract/documents/run-files';
import type { DrawnPicture } from './draw';
import { drawingsToAsk } from './asked-pictures';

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
