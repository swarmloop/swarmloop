import { loadingFailure } from './busy-page';

const SIZE = { width: 390, height: 844 };

describe('loadingFailure', () => {
  it('gives no failure when the page shows nothing that loads', async () => {
    const waits: unknown[] = [];
    const page = {
      waitForFunction: (_script: () => boolean, _arg: undefined, options: { timeout: number }) => {
        waits.push(options.timeout);
        return Promise.resolve();
      },
    };
    expect(await loadingFailure(page, SIZE)).toBeNull();
    expect(waits).toEqual([15_000]);
  });

  it('says the page still loads, with the size, when the wait runs out', async () => {
    const page = {
      waitForFunction: () => Promise.reject(Object.assign(new Error('Timeout'), { name: 'TimeoutError' })),
    };
    expect(await loadingFailure(page, SIZE)).toBe(
      'the page still shows a loading state (an element with aria-busy="true") after 15 s at 390x844',
    );
  });

  it('does not call a lost browser a loading page', async () => {
    const page = { waitForFunction: () => Promise.reject(new Error('Target closed')) };
    await expect(loadingFailure(page, SIZE)).rejects.toThrow('Target closed');
  });
});
