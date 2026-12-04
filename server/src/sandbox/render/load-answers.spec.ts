import { watchLoadAnswers, type LoadResponse } from './load-answers';

const ORIGIN = 'http://localhost:3921';

function answer(
  path: string,
  status: number,
  body: string | Error,
  options: { type?: string; origin?: string } = {},
): LoadResponse {
  return {
    url: () => `${options.origin ?? ORIGIN}${path}`,
    status: () => status,
    body: () => (body instanceof Error ? Promise.reject(body) : Promise.resolve(Buffer.from(body))),
    request: () => ({ resourceType: () => options.type ?? 'fetch' }),
  };
}

async function failuresOf(...responses: LoadResponse[]): Promise<string[]> {
  let handler: (response: LoadResponse) => void = () => undefined;
  const watch = watchLoadAnswers({ on: (_event, given) => (handler = given) }, ORIGIN);
  responses.forEach((response) => handler(response));
  return watch.failures();
}

describe('watchLoadAnswers', () => {
  it('names the path of a fetch that answered 404', async () => {
    expect(await failuresOf(answer('/api/runs?x=1', 404, 'Not found'))).toEqual([
      "the page's request /api/runs?x=1 answered 404",
    ]);
  });

  it('names the status of a failing xhr', async () => {
    expect(await failuresOf(answer('/api/x', 500, '{"a":1}', { type: 'xhr' }))).toEqual([
      "the page's request /api/x answered 500",
    ]);
  });

  it.each(['', '[]', '{}', 'null', ' [ ] \n'])('fails an answer whose body is %j as empty', async (body) => {
    expect(await failuresOf(answer('/api/x', 200, body))).toEqual(["the page's request /api/x answered empty"]);
  });

  it('keeps an answer with data, a text that is not JSON, another origin, a document and an image', async () => {
    expect(
      await failuresOf(
        answer('/api/a', 200, '[{"id":1}]'),
        answer('/api/log', 200, 'plain text'),
        answer('/api/b', 404, '', { origin: 'http://other:1' }),
        answer('/', 404, '', { type: 'document' }),
        answer('/logo.png', 404, '', { type: 'image' }),
      ),
    ).toEqual([]);
  });

  it('skips a body that cannot be read', async () => {
    expect(await failuresOf(answer('/api/x', 302, new Error('no body')))).toEqual([]);
  });

  it('gives one line per failing request, in arrival order', async () => {
    expect(await failuresOf(answer('/a', 404, ''), answer('/ok', 200, '[1]'), answer('/b', 200, '{}'))).toEqual([
      "the page's request /a answered 404",
      "the page's request /b answered empty",
    ]);
  });

  it('gives nothing when no response came', async () => {
    expect(await failuresOf()).toEqual([]);
  });
});
