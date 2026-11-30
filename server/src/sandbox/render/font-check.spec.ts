import { missingFonts } from './font-check';

describe('missingFonts', () => {
  it('passes when every face loaded', () => {
    expect(missingFonts([{ family: 'IBM Plex Sans', status: 'loaded' }])).toEqual([]);
  });

  it('names the family of a face that did not load, once', () => {
    const faces = [
      { family: 'IBM Plex Sans', status: 'loaded' },
      { family: 'IBM Plex Mono', status: 'error' },
      { family: 'IBM Plex Mono', status: 'unloaded' },
    ];
    expect(missingFonts(faces)).toEqual(['IBM Plex Mono']);
  });
});
