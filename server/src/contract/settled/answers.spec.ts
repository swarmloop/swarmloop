import { answerFailures, watchAnswers, type AnswerPage, type AnswerResponse } from './answers';
import { startBudget } from './wait-budget';
import { track } from './waiting-page.spec-helpers';

const ORIGIN = 'http://localhost:3921';
const GONE = new Error('Target page, context or browser has been closed');

function answer(
  path: string,
  status: number,
  body: string | Error,
  options: { type?: string; origin?: string; contentType?: string } = {},
): AnswerResponse {
  return {
    url: () => `${options.origin ?? ORIGIN}${path}`,
    status: () => status,
    headers: (): Record<string, string> =>
      options.contentType === undefined ? {} : { 'content-type': options.contentType },
    body: () => (body instanceof Error ? Promise.reject(body) : Promise.resolve(new TextEncoder().encode(body))),
    request: () => ({ resourceType: () => options.type ?? 'fetch' }),
  };
}

/** A page at `url` whose responses reach every listener, as a browser's do. */
function pageAt(url: string): { page: AnswerPage; emit: (response: AnswerResponse) => void } {
  const listeners: ((response: AnswerResponse) => void)[] = [];
  return {
    page: {
      url: () => url,
      on: (_event: 'response', handler: (response: AnswerResponse) => void) => {
        listeners.push(handler);
      },
    },
    emit: (response) => listeners.forEach((listener) => listener(response)),
  };
}

/** The failures of a watch on the app at ORIGIN, given the origin to judge against explicitly. */
async function failuresOf(...responses: AnswerResponse[]): Promise<string[]> {
  const { page, emit } = pageAt(`${ORIGIN}/`);
  watchAnswers(page, ORIGIN);
  responses.forEach(emit);
  return answerFailures(page);
}

/** The failures of a watch on the app, judged against the origin of the page itself. */
async function appFailuresOf(...responses: AnswerResponse[]): Promise<string[]> {
  const { page, emit } = pageAt(`${ORIGIN}/`);
  watchAnswers(page);
  responses.forEach(emit);
  return answerFailures(page);
}

describe('watchAnswers', () => {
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
    expect(await failuresOf(answer('/api/x', 302, GONE))).toEqual([]);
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

  it('names an error answer and an empty answer, and leaves a good answer out', async () => {
    expect(
      await appFailuresOf(
        answer('/swarmloop-api/runs', 500, 'boom'),
        answer('/swarmloop-api/tasks', 200, ' [] '),
        answer('/swarmloop-api/settings', 200, '{"a":1}'),
      ),
    ).toEqual([
      "the page's request /swarmloop-api/runs answered 500",
      "the page's request /swarmloop-api/tasks answered empty",
    ]);
  });

  it('reads a body as its answer arrives, so a body a navigation took away is judged by its status', async () => {
    const { page, emit } = pageAt(`${ORIGIN}/`);
    let pageOpen = true;
    const body = (text: string) => () =>
      pageOpen ? Promise.resolve(new TextEncoder().encode(text)) : Promise.reject(GONE);
    watchAnswers(page);
    emit({ ...answer('/swarmloop-api/runs', 200, ''), body: body('') });
    emit({ ...answer('/swarmloop-api/tasks', 200, ''), body: body('[{"id":1}]') });
    pageOpen = false;
    expect(await answerFailures(page)).toEqual(["the page's request /swarmloop-api/runs answered empty"]);
  });

  it('leaves out an answer whose body cannot be read while the page is open', async () => {
    expect(await appFailuresOf(answer('/swarmloop-api/runs', 302, GONE))).toEqual([]);
  });

  it('ignores a request that is not a fetch or xhr of the app', async () => {
    expect(await appFailuresOf(answer('/_next/static/chunk.js', 404, '', { type: 'script' }))).toEqual([]);
  });

  it('leaves out a picture that answers 200, whatever its body', async () => {
    expect(
      await appFailuresOf(
        answer('/swarmloop-api/files/home.png', 200, '', { contentType: 'image/png' }),
        answer('/swarmloop-api/files/away.png', 200, GONE, { contentType: 'image/png' }),
      ),
    ).toEqual([]);
  });

  it('names a picture that answers an error, by its status', async () => {
    expect(await appFailuresOf(answer('/swarmloop-api/files/home.png', 404, '', { contentType: 'image/png' }))).toEqual(
      ["the page's request /swarmloop-api/files/home.png answered 404"],
    );
  });

  it('leaves out a JSON answer whose body a navigation took away', async () => {
    expect(await appFailuresOf(answer('/swarmloop-api/runs', 200, GONE, { contentType: 'application/json' }))).toEqual(
      [],
    );
  });

  it('names an error answer whose body a navigation took away, by its status', async () => {
    expect(await appFailuresOf(answer('/swarmloop-api/runs', 500, GONE))).toEqual([
      "the page's request /swarmloop-api/runs answered 500",
    ]);
  });

  it('names each empty JSON answer, whichever empty form it takes', async () => {
    expect(
      await appFailuresOf(
        answer('/swarmloop-api/a', 200, '', { contentType: 'application/json' }),
        answer('/swarmloop-api/b', 200, '[]', { contentType: 'application/json' }),
        answer('/swarmloop-api/c', 200, '{}', { contentType: 'application/json' }),
        answer('/swarmloop-api/d', 200, 'null', { contentType: 'application/json' }),
      ),
    ).toEqual([
      "the page's request /swarmloop-api/a answered empty",
      "the page's request /swarmloop-api/b answered empty",
      "the page's request /swarmloop-api/c answered empty",
      "the page's request /swarmloop-api/d answered empty",
    ]);
  });

  it('names an empty answer that has no content type', async () => {
    expect(await appFailuresOf(answer('/swarmloop-api/runs', 200, ''))).toEqual([
      "the page's request /swarmloop-api/runs answered empty",
    ]);
  });

  it('judges a suffixed JSON type and leaves out a binary type', async () => {
    expect(
      await appFailuresOf(
        answer('/swarmloop-api/a', 200, '[]', { contentType: 'application/problem+json' }),
        answer('/swarmloop-api/b', 200, '', { contentType: 'application/octet-stream' }),
      ),
    ).toEqual(["the page's request /swarmloop-api/a answered empty"]);
  });

  it('judges the origin of the page when no origin is given, and leaves out another origin', async () => {
    expect(
      await appFailuresOf(
        answer('/swarmloop-api/runs', 404, '', { origin: 'http://other:1' }),
        answer('/swarmloop-api/tasks', 404, ''),
      ),
    ).toEqual(["the page's request /swarmloop-api/tasks answered 404"]);
  });

  it('replaces the watch of an earlier call, which then adds no line to the new one', async () => {
    const { page, emit } = pageAt(`${ORIGIN}/`);
    watchAnswers(page, ORIGIN);
    watchAnswers(page, ORIGIN);
    emit(answer('/a', 404, ''));
    expect(await answerFailures(page)).toEqual(["the page's request /a answered 404"]);
  });

  it('gives nothing for a page that has no watch', async () => {
    expect(await answerFailures(pageAt(`${ORIGIN}/`).page)).toEqual([]);
  });
});

describe('answerFailures within a budget', () => {
  /** A response whose body never ends. */
  function endless(path: string): AnswerResponse {
    return { ...answer(path, 200, ''), body: () => new Promise<Uint8Array>(() => undefined) };
  }

  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('names a request whose body never ends when the budget runs out, after the lines already judged', async () => {
    const { page, emit } = pageAt(`${ORIGIN}/`);
    watchAnswers(page, ORIGIN);
    emit(endless('/api/slow'));
    emit(answer('/api/gone', 404, ''));
    const result = track(answerFailures(page, startBudget(15_000)));
    await jest.advanceTimersByTimeAsync(14_999);
    expect(result.done()).toBe(false);
    await jest.advanceTimersByTimeAsync(1);
    expect(result.value()).toEqual([
      "the page's request /api/gone answered 404",
      "the page's request /api/slow had not finished answering after 15 s",
    ]);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('judges a body that ends in time as without a budget, and leaves no timer pending', async () => {
    const { page, emit } = pageAt(`${ORIGIN}/`);
    watchAnswers(page, ORIGIN);
    emit(answer('/api/runs', 200, ''));
    emit(answer('/api/ok', 200, '[1]'));
    expect(await answerFailures(page, startBudget(15_000))).toEqual(["the page's request /api/runs answered empty"]);
    expect(jest.getTimerCount()).toBe(0);
  });
});
