import { declaredFaces, fontFailure, fontsSettled, missingFonts, type FontFace } from './font-faces';
import { startBudget } from './wait-budget';
import { waitingPage } from './waiting-page.spec-helpers';

const SIZE = { width: 390, height: 844 };

function pageWithFaces(faces: FontFace[], holdsAfter: Record<string, number> = {}) {
  return {
    ...waitingPage(holdsAfter),
    evaluate: <R>(_script: () => R | Promise<R>) => Promise.resolve(faces) as unknown as Promise<R>,
  };
}

describe('missingFonts', () => {
  it('passes when every face loaded', () => {
    expect(missingFonts([{ family: 'IBM Plex Sans', status: 'loaded' }])).toEqual([]);
  });

  it('names the family of a face that did not load, once', () => {
    const faces = [
      { family: 'IBM Plex Sans', status: 'loaded' },
      { family: 'IBM Plex Mono', status: 'error' },
      { family: 'IBM Plex Mono', status: 'error' },
    ];
    expect(missingFonts(faces)).toEqual(['IBM Plex Mono']);
  });

  it('does not count a face the page never used', () => {
    expect(missingFonts([{ family: 'sans Fallback', status: 'unloaded' }])).toEqual([]);
  });

  it('does not count a failed face that names only local fonts', () => {
    expect(missingFonts([{ family: 'sans Fallback', status: 'error', local: true }])).toEqual([]);
  });
});

describe('fontFailure', () => {
  it('gives the family of a face that failed, with the size', async () => {
    expect(await fontFailure(pageWithFaces([{ family: 'IBM Plex Mono', status: 'error' }]), SIZE)).toBe(
      'font did not load: IBM Plex Mono (at 390x844)',
    );
  });

  it('leaves the size out of the line when the check has none', async () => {
    expect(await fontFailure(pageWithFaces([{ family: 'IBM Plex Mono', status: 'error' }]))).toBe(
      'font did not load: IBM Plex Mono',
    );
  });

  it('gives no failure for a face that loaded, a face never used, or a failed local() face', async () => {
    const faces: FontFace[] = [
      { family: 'IBM Plex Sans', status: 'loaded' },
      { family: 'IBM Plex Serif', status: 'unloaded' },
      { family: 'sans Fallback', status: 'error', local: true },
    ];
    expect(await fontFailure(pageWithFaces(faces), SIZE)).toBeNull();
  });
});

describe('fontFailure on fake time', () => {
  const LINE = "the page's fonts are still loading after 15 s";

  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('gives the wait its own line at the limit, and not before, with the size', async () => {
    const page = pageWithFaces([], { fontsSettled: Infinity });
    const started = performance.now();
    expect(await fontFailure(page, SIZE)).toBe(`${LINE} at 390x844`);
    expect(page.timeouts).toEqual([15_000]);
    expect(performance.now() - started).toBe(15_000);
  });

  it('leaves the size out of the wait line when the check has none', async () => {
    expect(await fontFailure(pageWithFaces([], { fontsSettled: Infinity }))).toBe(LINE);
  });

  it('waits only for what the budget has left', async () => {
    const budget = startBudget(15_000);
    jest.advanceTimersByTime(10_000);
    const page = pageWithFaces([], { fontsSettled: Infinity });
    const started = performance.now();
    expect(await fontFailure(page, SIZE, budget)).toBe(`${LINE} at 390x844`);
    expect(page.timeouts).toEqual([5_000]);
    expect(performance.now() - started).toBe(5_000);
  });

  it('names a read of the font faces that never answers, within what the budget leaves', async () => {
    const budget = startBudget(15_000);
    jest.advanceTimersByTime(10_000);
    const page = waitingPage({}, ['declaredFaces']);
    const started = performance.now();
    const line = fontFailure(page, SIZE, budget);
    await jest.advanceTimersByTimeAsync(5_000);
    expect(await line).toBe('the page did not answer the read of its font faces within 5 s at 390x844');
    expect(performance.now() - started).toBe(5_000);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('goes on to the faces once the fonts settled', async () => {
    const page = pageWithFaces([{ family: 'IBM Plex Mono', status: 'error' }], { fontsSettled: 4_000 });
    expect(await fontFailure(page, SIZE)).toBe('font did not load: IBM Plex Mono (at 390x844)');
    expect(page.timeouts).toEqual([15_000]);
  });
});

describe('fontsSettled', () => {
  afterEach(() => {
    Reflect.deleteProperty(globalThis, 'document');
  });

  it('is false while the fonts are loading and true once they are loaded', () => {
    Object.defineProperty(globalThis, 'document', { configurable: true, value: { fonts: { status: 'loading' } } });
    expect(fontsSettled()).toBe(false);
    Object.defineProperty(globalThis, 'document', { configurable: true, value: { fonts: { status: 'loaded' } } });
    expect(fontsSettled()).toBe(true);
  });
});

describe('declaredFaces', () => {
  /** A stand-in for the browser's CSSFontFaceRule: the font-family and src of one @font-face rule. */
  class FakeFontFaceRule {
    readonly style: { getPropertyValue(name: string): string };

    constructor(family: string, src: string) {
      this.style = { getPropertyValue: (name) => (name === 'src' ? src : family) };
    }
  }

  function stubFonts(faces: { family: string; status: string }[], rules: FakeFontFaceRule[]): void {
    Object.defineProperty(globalThis, 'CSSFontFaceRule', { configurable: true, value: FakeFontFaceRule });
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: {
        fonts: faces,
        styleSheets: [{ cssRules: rules }],
      },
    });
  }

  afterEach(() => {
    Reflect.deleteProperty(globalThis, 'document');
    Reflect.deleteProperty(globalThis, 'CSSFontFaceRule');
  });

  it('marks a face whose rule names no file as local, and a face with a url() as not', () => {
    stubFonts(
      [
        { family: 'Plex Sans', status: 'loaded' },
        { family: 'sans-local', status: 'error' },
      ],
      [
        new FakeFontFaceRule('"Plex Sans"', 'url(/fonts/plex.woff2)'),
        new FakeFontFaceRule('sans-local', 'local("Arial")'),
      ],
    );
    expect(declaredFaces()).toEqual([
      { family: 'Plex Sans', status: 'loaded', local: false },
      { family: 'sans-local', status: 'error', local: true },
    ]);
  });
});
