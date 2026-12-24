import { RENDER_REQUESTS_PER_VISIT, renderRounds } from './render-rounds';

type Value = { asks: number };

const wants = (value: Value): boolean => value.asks > 0;

/** The text of the request after the last render, for a caller whose final result leaves out `field`. */
const noMoreRenders = (field: string) =>
  `No more renders are made in this visit: ${RENDER_REQUESTS_PER_VISIT} were made. Correct what you saw and send the final result without \`${field}\`.`;

/**
 * A chat that records each text it is sent and each message it is asked for. Its follow-ups answer with the values
 * in `replies`, then with `after`.
 */
function visit(replies: Value[], after: Value = { asks: 0 }) {
  const texts: string[] = [];
  const asked: { value: Value; request: number }[] = [];
  const queue = [...replies];
  return {
    texts,
    asked,
    message: (value: Value, request: number): string => {
      asked.push({ value, request });
      return `request ${request}`;
    },
    again: (text: string): Promise<Value> => {
      texts.push(text);
      return Promise.resolve(queue.shift() ?? after);
    },
  };
}

describe('renderRounds', () => {
  it('asks the follow-up once per request while the value wants renders, counting requests from 1', async () => {
    const chat = visit([{ asks: 2 }, { asks: 0 }]);
    const result = await renderRounds({
      field: 'drawings',
      value: { asks: 1 },
      wants,
      message: chat.message,
      again: chat.again,
    });
    expect(chat.asked).toEqual([
      { value: { asks: 1 }, request: 1 },
      { value: { asks: 2 }, request: 2 },
    ]);
    expect(chat.texts).toEqual(['request 1', 'request 2']);
    expect(result).toEqual({ asks: 0 });
  });

  it(`stops at ${RENDER_REQUESTS_PER_VISIT} requests and gives the over-limit text that names the caller's field on the request after the last`, async () => {
    const chat = visit([], { asks: 1 });
    const result = await renderRounds({
      field: 'drawings',
      value: { asks: 1 },
      wants,
      message: chat.message,
      again: chat.again,
    });
    const requests = Array.from({ length: RENDER_REQUESTS_PER_VISIT }, (_, index) => index + 1);
    expect(chat.asked.map((item) => item.request)).toEqual(requests);
    expect(chat.texts).toEqual([...requests.map((request) => `request ${request}`), noMoreRenders('drawings')]);
    expect(result).toEqual({ asks: 1 });
  });

  it('never asks a follow-up when the value does not want renders at the start', async () => {
    const chat = visit([{ asks: 1 }]);
    const result = await renderRounds({
      field: 'render',
      value: { asks: 0 },
      wants,
      message: chat.message,
      again: chat.again,
    });
    expect(chat.texts).toEqual([]);
    expect(result).toEqual({ asks: 0 });
  });

  it('stops as soon as the new value does not want another round', async () => {
    const chat = visit([{ asks: 0 }, { asks: 1 }]);
    const result = await renderRounds({
      field: 'render',
      value: { asks: 1 },
      wants,
      message: chat.message,
      again: chat.again,
    });
    expect(chat.texts).toEqual(['request 1']);
    expect(result).toEqual({ asks: 0 });
  });

  it('passes a rejection of the message or of the follow-up through unchanged', async () => {
    const failingMessage = renderRounds({
      field: 'render',
      value: { asks: 1 },
      wants,
      message: () => Promise.reject(new Error('MESSAGE_FAILED')),
      again: () => Promise.resolve({ asks: 0 }),
    });
    await expect(failingMessage).rejects.toThrow('MESSAGE_FAILED');
    const failingAgain = renderRounds({
      field: 'render',
      value: { asks: 1 },
      wants,
      message: () => 'request',
      again: () => Promise.reject(new Error('AGAIN_FAILED')),
    });
    await expect(failingAgain).rejects.toThrow('AGAIN_FAILED');
  });
});
