import type { Browser, BrowserContext, Page, Response } from '@playwright/test';
import { describe, expect, it } from 'vitest';
import { startWorker, workerLine, type WorkerReady } from './worker-start.spec-helpers';

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: Error) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function answerOf(responseEnd: number): Response {
  return {
    url: () => 'http://x/swarmloop-api/overview',
    request: () => ({ timing: () => ({ responseEnd }) }),
    finished: () => Promise.resolve(null),
  } as unknown as Response;
}

/** A browser whose one context opens a popup window; the app's first document and first API answer are driven by the test. */
function fakeBrowser(): {
  browser: Browser;
  context: BrowserContext;
  options: unknown[];
  closed: string[];
  document: Deferred<Response>;
  api: Deferred<Response>;
} {
  const closed: string[] = [];
  const options: unknown[] = [];
  const document = deferred<Response>();
  const api = deferred<Response>();
  const popup = {
    waitForResponse: () => api.promise,
    goto: () => document.promise,
    close: () => {
      closed.push('window');
      return Promise.resolve();
    },
  } as unknown as Page;
  const opener = {
    waitForEvent: () => Promise.resolve(popup),
    evaluate: () => Promise.resolve(),
    close: () => {
      closed.push('opener');
      return Promise.resolve();
    },
  } as unknown as Page;
  const context = { newPage: () => Promise.resolve(opener) } as unknown as BrowserContext;
  const browser = {
    newContext: (given: unknown) => {
      options.push(given);
      return Promise.resolve(context);
    },
  } as unknown as Browser;
  return { browser, context, options, closed, document, api };
}

async function settle(): Promise<void> {
  for (let turn = 0; turn < 20; turn++) await Promise.resolve();
}

describe('startWorker', () => {
  it('stays pending until the app has loaded and answered from its API, then gives the context its tests use', async () => {
    const fake = fakeBrowser();
    let ready: WorkerReady | undefined;
    const started = startWorker(fake.browser, 'http://app').then((value) => {
      ready = value;
    });
    fake.document.resolve(answerOf(120));
    await settle();
    expect(ready).toBeUndefined();

    fake.api.resolve(answerOf(340));
    await started;
    expect(ready?.context).toBe(fake.context);
    expect(ready?.firstAnswerMs).toBe(120);
    expect(ready?.firstApiAnswerMs).toBe(340);
    expect(fake.options).toEqual([{ baseURL: 'http://app' }]);
  });

  it('closes the window it warmed up in and its opener, and leaves the context open', async () => {
    const fake = fakeBrowser();
    fake.document.resolve(answerOf(1));
    fake.api.resolve(answerOf(2));
    await startWorker(fake.browser, undefined);
    expect(fake.closed.sort()).toEqual(['opener', 'window']);
  });

  it('fails with the error of an app that does not load, and closes its window', async () => {
    const fake = fakeBrowser();
    fake.document.reject(new Error('net::ERR_CONNECTION_REFUSED'));
    const started = startWorker(fake.browser, 'http://app');
    await expect(started).rejects.toThrow('net::ERR_CONNECTION_REFUSED');
    expect(fake.closed).toContain('window');
  });
});

describe('workerLine', () => {
  const ready = (phases: Partial<WorkerReady>): WorkerReady => ({
    context: {} as BrowserContext,
    contextMs: 12.4,
    windowMs: 800.6,
    ...phases,
  });

  it('prints each phase of the start in milliseconds', () => {
    expect(workerLine(552.2, ready({ firstAnswerMs: 1954.4, firstApiAnswerMs: 200 }))).toBe(
      "worker ready: attach through the CDP door and relay 552 ms, context 12 ms, page in its own window 801 ms, app's first answer 1954 ms, first API answer 200 ms",
    );
  });

  it('says not seen for a phase that was not seen', () => {
    expect(workerLine(1, ready({}))).toContain("app's first answer not seen, first API answer not seen");
  });
});
