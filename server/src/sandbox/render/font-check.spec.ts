import { missingFonts } from './font-check';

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
