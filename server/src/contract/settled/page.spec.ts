import { watchAnswers, type AnswerResponse } from './answers';
import { pageFailure, settledPage, type SettledPage } from './page';

const ORIGIN = 'http://localhost:3921';
const SIZE = { width: 390, height: 844 };

function timeout(): Error {
  return Object.assign(new Error('Timeout'), { name: 'TimeoutError' });
}

/**
 * A page that records the checks it is asked for, in order. Its layout moves when `layoutMoves` is set, and its fonts are
 * `faces`. The busy script runs against the stubbed document. Its responses reach the watch of the answers rule.
 */
function fakePage(options: { layoutMoves?: boolean; faces?: { family: string; status: string }[] } = {}) {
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
          throw timeout();
        }
        return;
      }
      calls.push('busy');
      if (!(await script())) {
        throw timeout();
      }
    },
    evaluate: () => {
      calls.push('fonts');
      return Promise.resolve(options.faces ?? []);
    },
  };
  const emit = (response: AnswerResponse) => listeners.forEach((listener) => listener(response));
  return { page, calls, emit };
}

function answerOf(path: string, status: number): AnswerResponse {
  return {
    url: () => `${ORIGIN}${path}`,
    status: () => status,
    headers: () => ({}),
    body: () => Promise.resolve(new TextEncoder().encode('[1]')),
    request: () => ({ resourceType: () => 'fetch' }),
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
    expect(await pageFailure(page, { size: SIZE })).toBe("the page's request /api/x answered 404");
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
