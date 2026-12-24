import { loadingFailure, nothingBusy } from './busy-marks';
import { READ_FLOOR_MS, startBudget } from './wait-budget';
import { waitingPage } from './waiting-page.spec-helpers';

const SIZE = { width: 390, height: 844 };

function stubDocument(busy: boolean): void {
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: { querySelector: () => (busy ? {} : null) },
  });
}

afterEach(() => {
  Reflect.deleteProperty(globalThis, 'document');
});

describe('loadingFailure', () => {
  it('gives no failure when the page shows nothing that loads', async () => {
    const waits: unknown[] = [];
    const page = {
      waitForFunction: (_script: () => unknown, _arg: undefined, options: { timeout: number }) => {
        waits.push(options.timeout);
        return Promise.resolve();
      },
      evaluate: () => Promise.reject(new Error('this case asks for no single check')),
    };
    expect(await loadingFailure(page, SIZE)).toBeNull();
    expect(waits).toEqual([15_000]);
  });

  it('says the page still loads, with the size, when the wait runs out', async () => {
    const page = {
      waitForFunction: () => Promise.reject(Object.assign(new Error('Timeout'), { name: 'TimeoutError' })),
      evaluate: () => Promise.reject(new Error('this case asks for no single check')),
    };
    expect(await loadingFailure(page, SIZE)).toBe(
      'the page still shows a loading state (an element with aria-busy="true") after 15 s at 390x844',
    );
  });

  it('does not call a lost browser a loading page', async () => {
    const page = {
      waitForFunction: () => Promise.reject(new Error('Target closed')),
      evaluate: () => Promise.reject(new Error('this case asks for no single check')),
    };
    await expect(loadingFailure(page, SIZE)).rejects.toThrow('Target closed');
  });

  it('leaves the size out of the line when the check has none', async () => {
    const page = {
      waitForFunction: () => Promise.reject(Object.assign(new Error('Timeout'), { name: 'TimeoutError' })),
      evaluate: () => Promise.reject(new Error('this case asks for no single check')),
    };
    expect(await loadingFailure(page)).toBe(
      'the page still shows a loading state (an element with aria-busy="true") after 15 s',
    );
  });

  it('is not settled while an element is still marked aria-busy', async () => {
    const page = {
      waitForFunction: async (script: () => boolean | Promise<boolean>) => {
        if (!(await script())) {
          throw Object.assign(new Error('Timeout'), { name: 'TimeoutError' });
        }
      },
      evaluate: () => Promise.reject(new Error('this case asks for no single check')),
    };
    stubDocument(true);
    expect(await loadingFailure(page, SIZE)).toContain('the page still shows a loading state');
    stubDocument(false);
    expect(await loadingFailure(page, SIZE)).toBeNull();
  });
});

describe('loadingFailure within a budget', () => {
  const LINE = 'the page still shows a loading state (an element with aria-busy="true") after 15 s at 390x844';

  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('gives its line exactly when the budget runs out, not before', async () => {
    const page = waitingPage({ nothingBusy: Infinity });
    const started = performance.now();
    expect(await loadingFailure(page, SIZE, startBudget(15_000))).toBe(LINE);
    expect(page.timeouts).toEqual([15_000]);
    expect(performance.now() - started).toBe(15_000);
  });

  it('waits only for what the budget has left', async () => {
    const budget = startBudget(15_000);
    jest.advanceTimersByTime(10_000);
    const page = waitingPage({ nothingBusy: Infinity });
    const started = performance.now();
    expect(await loadingFailure(page, SIZE, budget)).toBe(LINE);
    expect(page.timeouts).toEqual([5_000]);
    expect(performance.now() - started).toBe(5_000);
  });

  it('gives its line without a wait when the budget is spent', async () => {
    const budget = startBudget(15_000);
    jest.advanceTimersByTime(16_000);
    const page = waitingPage({ nothingBusy: Infinity });
    expect(await loadingFailure(page, SIZE, budget)).toBe(LINE);
    expect(page.timeouts).toEqual([]);
  });

  it('names a page that does not answer its single check on a spent budget, at the floor', async () => {
    const budget = startBudget(15_000);
    jest.advanceTimersByTime(16_000);
    const page = waitingPage({}, ['nothingBusy']);
    const started = performance.now();
    const line = loadingFailure(page, SIZE, budget);
    await jest.advanceTimersByTimeAsync(READ_FLOOR_MS);
    expect(await line).toBe(`${LINE}, and the page did not answer its last check within 0.5 s`);
    expect(performance.now() - started).toBe(READ_FLOOR_MS);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('names the limit the budget had, not the whole limit', async () => {
    const page = waitingPage({ nothingBusy: Infinity });
    expect(await loadingFailure(page, SIZE, startBudget(15_000, { endsAt: performance.now() + 11_000 }))).toBe(
      LINE.replace('15 s', '9 s'),
    );
  });
});

describe('nothingBusy', () => {
  it('is false while an element is marked aria-busy, and true when none is', () => {
    stubDocument(true);
    expect(nothingBusy()).toBe(false);
    stubDocument(false);
    expect(nothingBusy()).toBe(true);
  });
});
