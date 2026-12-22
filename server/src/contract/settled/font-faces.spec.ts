import { declaredFaces, fontFailure, missingFonts, type FontFace } from './font-faces';

const SIZE = { width: 390, height: 844 };

function pageWithFaces(faces: FontFace[]) {
  return { evaluate: (_script: () => unknown) => Promise.resolve(faces) };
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
        fonts: Object.assign(faces, { ready: Promise.resolve() }),
        styleSheets: [{ cssRules: rules }],
      },
    });
  }

  afterEach(() => {
    Reflect.deleteProperty(globalThis, 'document');
    Reflect.deleteProperty(globalThis, 'CSSFontFaceRule');
  });

  it('marks a face whose rule names no file as local, and a face with a url() as not', async () => {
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
    expect(await declaredFaces()).toEqual([
      { family: 'Plex Sans', status: 'loaded', local: false },
      { family: 'sans-local', status: 'error', local: true },
    ]);
  });
});
