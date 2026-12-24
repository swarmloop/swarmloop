import { fileRoute, type RunImageView } from '../../../contract/documents/run-files';
import { RENDER_REQUESTS_PER_VISIT } from '../../shared/screens/render-rounds';
import type { DrawnPicture } from './draw';
import { seeRenders } from './see-renders';

const RENDER = '/work/brief/images/plan/7/drawing-overview-20x10-light.png';

function picture(): DrawnPicture {
  const image: RunImageView = {
    step: 'plan',
    round: '7',
    kind: 'drawing',
    screen: 'overview',
    width: 20,
    height: 10,
    scheme: 'light',
    path: fileRoute('PROJ-1', 'images', 'plan/7/drawing-overview-20x10-light.png'),
  };
  return { drawing: { page: 'overview', html: '<main></main>' }, images: [image] };
}

describe('seeRenders', () => {
  it('shows the agent the paths of its renders in the first message', async () => {
    const messages: string[] = [];
    const value = await seeRenders({
      key: 'PROJ-1',
      value: { drawn: [picture()] },
      redraw: async (message) => {
        messages.push(message);
        return { drawn: [] };
      },
    });
    expect(messages[0]).toContain(RENDER);
    expect(value).toEqual({ drawn: [] });
  });

  it('starts no round for a result with no drawn pictures', async () => {
    const value = await seeRenders({
      key: 'PROJ-1',
      value: { drawn: [] as DrawnPicture[] },
      redraw: async () => {
        throw new Error('a round was started');
      },
    });
    expect(value).toEqual({ drawn: [] });
  });

  it('ends the rounds when a redraw comes back with no drawn picture', async () => {
    let calls = 0;
    await seeRenders({
      key: 'PROJ-1',
      value: { drawn: [picture()] },
      redraw: async () => {
        calls++;
        return { drawn: [] };
      },
    });
    expect(calls).toBe(1);
  });

  it(`redraws up to ${RENDER_REQUESTS_PER_VISIT} times with a message, then the next request gets the over-limit text`, async () => {
    const messages: string[] = [];
    await seeRenders({
      key: 'PROJ-1',
      value: { drawn: [picture()] },
      redraw: async (message) => {
        messages.push(message);
        return { drawn: [picture()] };
      },
    });
    expect(messages).toHaveLength(RENDER_REQUESTS_PER_VISIT + 1);
    expect(messages.slice(0, RENDER_REQUESTS_PER_VISIT).every((message) => message.includes(RENDER))).toBe(true);
    expect(messages.at(-1)).toBe(
      `No more renders are made in this visit: ${RENDER_REQUESTS_PER_VISIT} were made. Correct what you saw and send the final result without \`drawings\`.`,
    );
  });

  it('passes a rejection of redraw through', async () => {
    await expect(
      seeRenders({
        key: 'PROJ-1',
        value: { drawn: [picture()] },
        redraw: () => Promise.reject(new Error('renderer unreachable')),
      }),
    ).rejects.toThrow('renderer unreachable');
  });
});
