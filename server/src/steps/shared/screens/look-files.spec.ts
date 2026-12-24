import { drawingName, drawnLookName, pageScreenshotName, stateScreenshotName } from './look-files';

describe('pageScreenshotName', () => {
  it('names the page screenshot of one size in one scheme, as captureScreens writes it', () => {
    expect(pageScreenshotName({ page: 'backlogs', width: 1440, height: 900, scheme: 'light' })).toBe(
      'backlogs-1440x900-light.png',
    );
  });
});

describe('stateScreenshotName', () => {
  it('names a state screenshot under looks, by page, state, size and scheme', () => {
    expect(
      stateScreenshotName({ page: 'backlogs', state: 'switch-open', width: 1440, height: 900, scheme: 'dark' }),
    ).toBe('looks/backlogs/switch-open-1440x900-dark.png');
  });
});

describe('drawingName', () => {
  it('names a page drawing by its page, and a state drawing by its page and state', () => {
    expect(drawingName('backlogs')).toBe('backlogs');
    expect(drawingName('backlogs', 'switch-open')).toBe('backlogs--switch-open');
  });
});

describe('drawnLookName', () => {
  it('names the copy of a drawing render in the attachments, for a page drawing and for a state drawing', () => {
    expect(drawnLookName({ name: 'home', width: 1440, height: 900, scheme: 'light' })).toBe(
      'drawn-home-1440x900-light.png',
    );
    expect(drawnLookName({ name: drawingName('home', 'menu-open'), width: 390, height: 844, scheme: 'dark' })).toBe(
      'drawn-home--menu-open-390x844-dark.png',
    );
  });
});
