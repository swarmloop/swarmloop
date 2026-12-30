import { watchAnswers, type AnswerResponse, type StatedAnswer } from './answers';
import { pageFailure, settledPage, type SettledPage } from './page';
import { handTestDeadline } from './test-deadline';
import { TEST_DEADLINE_MARGIN_MS } from './wait-budget';
import { timeoutError, waitingPage } from './waiting-page.spec-helpers';

const ORIGIN = 'http://localhost:3921';
const SIZE = { width: 390, height: 844 };

/**
 * A page that records the checks it is asked for, in order. Its layout moves when `layoutMoves` is set, and its fonts are
 * `faces`. The busy script runs against the stubbed document. Its responses reach the watch of the answers rule.
 */
function fakePage(
  options: {
    layoutMoves?: boolean;
    faces?: { family: string; status: string }[];
    /** Runs when the busy wait asks, before it reads the document. */
    beforeBusyCheck?: () => void;
  } = {},
) {
  const calls: string[] = [];
  const listeners: ((response: AnswerResponse) => void)[] = [];
  const page: SettledPage = {
    url: () => `${ORIGIN}/`,
    on: (_event: 'response', handler: (response: AnswerResponse) => void) => {
      listeners.push(handler);
    },
    waitForFunction: async (script: () => boolean | Promise<boolean>) => {
      if (script.name === 'landmarksStill') {
        calls.push('layout');
        if (options.layoutMoves) {
          throw timeoutError();
        }
        return;
      }
      if (script.name === 'fontsSettled') {
        return;
      }
      calls.push('busy');
      options.beforeBusyCheck?.();
      if (!(await script())) {
        throw timeoutError();
      }
    },
    evaluate: <R>() => {
      calls.push('fonts');
      return Promise.resolve(options.faces ?? []) as unknown as Promise<R>;
    },
  };
  const emit = (response: AnswerResponse) => listeners.forEach((listener) => listener(response));
  return { page, calls, emit };
}

function answerOf(path: string, status: number, body = '[1]'): AnswerResponse {
  return {
    url: () => `${ORIGIN}${path}`,
    status: () => status,
    headers: () => ({}),
    body: () => Promise.resolve(new TextEncoder().encode(body)),
    request: () => ({ resourceType: () => 'fetch', method: () => 'GET' }),
  };
}

/** Stubs the document's aria-busy elements: one is there while `busy` is set. */
function stubDocument(busy: boolean): void {
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: { querySelector: () => (busy ? {} : null) },
  });
}

afterEach(() => {
  Reflect.deleteProperty(globalThis, 'document');
});

describe('pageFailure', () => {
  it('gives no failure for a settled app page', async () => {
    stubDocument(false);
    const { page } = fakePage();
    watchAnswers(page, ORIGIN);
    expect(await pageFailure(page, { size: SIZE })).toBeNull();
  });

  it('returns a failed answer before the busy wait runs', async () => {
    stubDocument(true);
    const { page, calls, emit } = fakePage();
    watchAnswers(page, ORIGIN);
    emit(answerOf('/api/x', 404));
    expect(await pageFailure(page, { size: SIZE })).toBe("the page's request GET /api/x answered 404");
    expect(calls).toEqual([]);
  });

  it('is not settled while an element is still marked aria-busy, and says so with the size', async () => {
    stubDocument(true);
    const { page } = fakePage();
    expect(await pageFailure(page, { size: SIZE })).toBe(
      'the page still shows a loading state (an element with aria-busy="true") after 15 s at 390x844',
    );
  });

  it('gives the font line when a face the page asked for failed to load', async () => {
    stubDocument(false);
    const { page } = fakePage({ faces: [{ family: 'IBM Plex Mono', status: 'error' }] });
    expect(await pageFailure(page, { size: SIZE })).toBe('font did not load: IBM Plex Mono (at 390x844)');
  });

  it('gives the layout line when the boxes of the landmarks still move', async () => {
    stubDocument(false);
    const { page } = fakePage({ layoutMoves: true });
    expect(await pageFailure(page, { size: SIZE })).toBe("the page's layout still moves after 15 s at 390x844");
  });

  it('runs the checks in the order answers, busy, fonts, layout, and stops at the first failure', async () => {
    stubDocument(false);
    const clean = fakePage();
    expect(await pageFailure(clean.page, { size: SIZE })).toBeNull();
    expect(clean.calls).toEqual(['busy', 'fonts', 'layout']);

    stubDocument(true);
    const busy = fakePage({ faces: [{ family: 'IBM Plex Mono', status: 'error' }], layoutMoves: true });
    await pageFailure(busy.page, { size: SIZE });
    expect(busy.calls).toEqual(['busy']);
  });

  it('waits for a drawing to stop showing a loading state, and gives the loading line when it does not', async () => {
    stubDocument(true);
    const { page, calls } = fakePage({ layoutMoves: true });
    expect(await pageFailure(page, { size: SIZE, app: false })).toBe(
      'the page still shows a loading state (an element with aria-busy="true") after 15 s at 390x844',
    );
    expect(calls).toEqual(['busy']);
  });

  it('judges the fonts of a settled drawing after its loading state, and never its layout', async () => {
    stubDocument(false);
    const { page, calls } = fakePage({ faces: [{ family: 'IBM Plex Mono', status: 'error' }], layoutMoves: true });
    expect(await pageFailure(page, { size: SIZE, app: false })).toBe('font did not load: IBM Plex Mono (at 390x844)');
    expect(calls).toEqual(['busy', 'fonts']);
  });

  it('gives no failure for a settled drawing, and runs no layout check', async () => {
    stubDocument(false);
    const { page, calls } = fakePage({ layoutMoves: true });
    expect(await pageFailure(page, { size: SIZE, app: false })).toBeNull();
    expect(calls).toEqual(['busy', 'fonts']);
  });
});

describe('pageFailure with stated answers', () => {
  const NEVER = "the page's request GET /api/x never answered 403, the answer stated for it";
  const stated = (path: string, status: number | 'empty'): StatedAnswer => ({ method: 'GET', path, status });

  it('passes a counted 403 and a counted empty list', async () => {
    stubDocument(false);
    const { page, emit } = fakePage();
    watchAnswers(page, ORIGIN, { counted: [stated('/api/x', 403), stated('/api/runs', 'empty')], uncounted: [] });
    emit(answerOf('/api/x', 403, 'Forbidden'));
    emit(answerOf('/api/runs', 200, '[]'));
    expect(await pageFailure(page, { size: SIZE })).toBeNull();
  });

  it('fails a counted 403 that another status answers', async () => {
    stubDocument(false);
    const { page, emit } = fakePage();
    watchAnswers(page, ORIGIN, { counted: [stated('/api/x', 403)], uncounted: [] });
    emit(answerOf('/api/x', 404));
    expect(await pageFailure(page, { size: SIZE })).toBe("the page's request GET /api/x answered 404");
  });

  it('fails a counted empty list that has data, and a counted 403 whose request never comes', async () => {
    stubDocument(false);
    const data = fakePage();
    watchAnswers(data.page, ORIGIN, { counted: [stated('/api/runs', 'empty')], uncounted: [] });
    data.emit(answerOf('/api/runs', 200, '[1]'));
    expect(await pageFailure(data.page, { size: SIZE })).toBe(
      "the page's request GET /api/runs never answered empty, the answer stated for it",
    );
    const never = fakePage();
    watchAnswers(never.page, ORIGIN, { counted: [stated('/api/x', 403)], uncounted: [] });
    expect(await pageFailure(never.page, { size: SIZE })).toBe(NEVER);
  });

  it('passes a counted request that arrives while the page is still busy', async () => {
    let busy = true;
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: { querySelector: () => (busy ? {} : null) },
    });
    const fake = fakePage({
      beforeBusyCheck: () => {
        fake.emit(answerOf('/api/x', 403));
        busy = false;
      },
    });
    watchAnswers(fake.page, ORIGIN, { counted: [stated('/api/x', 403)], uncounted: [] });
    expect(await pageFailure(fake.page, { size: SIZE })).toBeNull();
  });

  it('fails an answer that only an uncounted line states, and says it was not counted', async () => {
    stubDocument(false);
    const { page, emit } = fakePage();
    watchAnswers(page, ORIGIN, { counted: [], uncounted: [stated('/api/x', 404)] });
    emit(answerOf('/api/x', 404));
    expect(await pageFailure(page, { size: SIZE })).toBe(
      "the page's request GET /api/x answered 404; .swarmloop.json of the tree states this answer, but it was not counted, because neither the run's base nor the task's brief names it",
    );
  });
});

describe('pageFailure on fake time', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  /**
   * A page whose waits each hold after `holdsAfter[name]` ms, or never, within their own timeout. A single check of a
   * script is answered by the same table, takes no time and is recorded in `checks`.
   */
  function slowPage(holdsAfter: Record<string, number>): SettledPage & { checks: string[] } {
    const waiting = waitingPage(holdsAfter);
    const fonts = fakePage().page;
    return {
      ...fonts,
      checks: waiting.checks,
      waitForFunction: (script, arg, options) => waiting.waitForFunction(script, arg, options),
      evaluate: (script) => (script.name === 'declaredFaces' ? fonts.evaluate(script) : waiting.evaluate(script)),
    };
  }

  it('gives the font line at the limit from its start when the loading state held for 10 s and the fonts never settle', async () => {
    const started = performance.now();
    const page = slowPage({ nothingBusy: 10_000, fontsSettled: Infinity });
    expect(await pageFailure(page, { size: SIZE })).toBe("the page's fonts are still loading after 15 s at 390x844");
    expect(performance.now() - started).toBe(15_000);
  });

  it('reports the layout line within the limit when every wait holds just before its time runs out', async () => {
    const started = performance.now();
    const page = slowPage({ nothingBusy: 5_000, fontsSettled: 4_999, landmarksStill: Infinity });
    expect(await pageFailure(page, { size: SIZE })).toBe("the page's layout still moves after 15 s at 390x844");
    expect(performance.now() - started).toBe(15_000);
  });

  it('passes a later wait whose state is there when an earlier wait spent the budget', async () => {
    const started = performance.now();
    const page = slowPage({ nothingBusy: 15_000 });
    expect(await pageFailure(page, { size: SIZE })).toBeNull();
    expect(page.checks).toEqual(['fontsSettled', 'landmarksStill']);
    expect(performance.now() - started).toBe(15_000);
  });

  it('gives the font line of a state it checked once when an earlier wait spent the budget', async () => {
    const started = performance.now();
    const page = slowPage({ nothingBusy: 15_000, fontsSettled: Infinity });
    expect(await pageFailure(page, { size: SIZE })).toBe("the page's fonts are still loading after 15 s at 390x844");
    expect(page.checks).toEqual(['fontsSettled']);
    expect(performance.now() - started).toBe(15_000);
  });

  it('reports two calls of one test inside its deadline, the second with the limit that is left', async () => {
    const started = performance.now();
    const holdsAfter: Record<string, number> = { nothingBusy: 14_000 };
    const page = slowPage(holdsAfter);
    handTestDeadline(page, () => started + 30_000);
    await settledPage(page);
    expect(performance.now() - started).toBe(14_000);
    holdsAfter.landmarksStill = Infinity;
    await expect(settledPage(page)).rejects.toThrow("the page's layout still moves after 14 s");
    expect(performance.now() - started).toBeLessThanOrEqual(30_000 - TEST_DEADLINE_MARGIN_MS);
  });

  it('keeps the whole limit for a call whose test deadline is far, as the capture has no deadline', async () => {
    const started = performance.now();
    const page = slowPage({ nothingBusy: 5_000, fontsSettled: 4_999, landmarksStill: Infinity });
    handTestDeadline(page, () => started + 120_000);
    await expect(settledPage(page)).rejects.toThrow("the page's layout still moves after 15 s");
    expect(performance.now() - started).toBe(15_000);
  });

  it('gives the mockup its own budget for the font wait', async () => {
    const started = performance.now();
    const page = slowPage({ fontsSettled: Infinity });
    expect(await pageFailure(page, { size: SIZE, app: false })).toBe(
      "the page's fonts are still loading after 15 s at 390x844",
    );
    expect(performance.now() - started).toBe(15_000);
  });
});

describe('settledPage', () => {
  it('resolves when the page is settled', async () => {
    stubDocument(false);
    const { page } = fakePage();
    await expect(settledPage(page)).resolves.toBeUndefined();
  });

  it('throws with the reason when the page is not settled', async () => {
    stubDocument(true);
    const { page } = fakePage();
    await expect(settledPage(page)).rejects.toThrow('the page still shows a loading state');
  });
});
