import { landmarksStill, layoutFailure } from './landmark-boxes';
import { startBudget } from './wait-budget';
import { waitingPage } from './waiting-page.spec-helpers';

const SIZE = { width: 1440, height: 900 };

function timeout(): Error {
  return Object.assign(new Error('Timeout 15000ms exceeded'), { name: 'TimeoutError' });
}

describe('layoutFailure', () => {
  it('gives no failure when the layout holds', async () => {
    const waits: number[] = [];
    const page = {
      waitForFunction: (_script: () => unknown, _arg: undefined, options: { timeout: number }) => {
        waits.push(options.timeout);
        return Promise.resolve();
      },
      evaluate: () => Promise.reject(new Error('this case asks for no single check')),
    };
    expect(await layoutFailure(page, SIZE)).toBeNull();
    expect(waits).toEqual([15_000]);
  });

  it('says the layout still moves, with the size, when the wait runs out', async () => {
    const page = {
      waitForFunction: () => Promise.reject(timeout()),
      evaluate: () => Promise.reject(new Error('this case asks for no single check')),
    };
    expect(await layoutFailure(page, SIZE)).toBe("the page's layout still moves after 15 s at 1440x900");
  });

  it('leaves the size out of the line when the check has none', async () => {
    const page = {
      waitForFunction: () => Promise.reject(timeout()),
      evaluate: () => Promise.reject(new Error('this case asks for no single check')),
    };
    expect(await layoutFailure(page)).toBe("the page's layout still moves after 15 s");
  });

  it('does not call a lost browser a moving layout', async () => {
    const page = {
      waitForFunction: () => Promise.reject(new Error('Target closed')),
      evaluate: () => Promise.reject(new Error('this case asks for no single check')),
    };
    await expect(layoutFailure(page, SIZE)).rejects.toThrow('Target closed');
  });
});

describe('layoutFailure within a budget', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('gives the layout line after what the budget has left', async () => {
    const budget = startBudget(15_000);
    jest.advanceTimersByTime(12_000);
    const page = waitingPage({ landmarksStill: Infinity });
    const started = performance.now();
    expect(await layoutFailure(page, SIZE, budget)).toBe("the page's layout still moves after 15 s at 1440x900");
    expect(page.timeouts).toEqual([3_000]);
    expect(performance.now() - started).toBe(3_000);
  });

  it('names the limit the budget had, not the whole limit', async () => {
    const page = waitingPage({ landmarksStill: Infinity });
    expect(await layoutFailure(page, SIZE, startBudget(9_000))).toBe(
      "the page's layout still moves after 9 s at 1440x900",
    );
    expect(page.timeouts).toEqual([9_000]);
  });
});

describe('landmarksStill', () => {
  /** Stubs the page's landmarks and its animation frames: each frame moves the landmark's box when `moves` is set. */
  function stubLandmark(moves: boolean): void {
    let frames = 0;
    const landmark = { getBoundingClientRect: () => ({ x: frames, y: 0, width: 100, height: 40 }) };
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: { querySelectorAll: () => [landmark] },
    });
    Object.defineProperty(globalThis, 'requestAnimationFrame', {
      configurable: true,
      value: (callback: (time: number) => void) => {
        if (moves) {
          frames += 1;
        }
        callback(0);
        return 0;
      },
    });
  }

  afterEach(() => {
    Reflect.deleteProperty(globalThis, 'document');
    Reflect.deleteProperty(globalThis, 'requestAnimationFrame');
  });

  it('is false when a landmark box differs between the two frames', async () => {
    stubLandmark(true);
    expect(await landmarksStill()).toBe(false);
  });

  it('is true when the boxes of the landmarks are equal over the two frames', async () => {
    stubLandmark(false);
    expect(await landmarksStill()).toBe(true);
  });

  it('is true when the page has no landmark', async () => {
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: { querySelectorAll: () => [] },
    });
    Object.defineProperty(globalThis, 'requestAnimationFrame', {
      configurable: true,
      value: (callback: (time: number) => void) => callback(0),
    });
    expect(await landmarksStill()).toBe(true);
  });
});
