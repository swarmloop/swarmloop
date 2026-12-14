import type { BrowserContext, Page, Response } from '@playwright/test';
import { describe, expect, it } from 'vitest';
import type { WorkerReady } from './phase-lines.spec-helpers';
import { startWorker } from './worker-start.spec-helpers';
import type { WorkerTargets } from './worker-targets.spec-helpers';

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

/** Targets whose one context opens a popup window; the app's first document and first API answer are driven by the test. */
function fakeTargets(): {
  targets: Pick<WorkerTargets, 'newContext'>;
  options: unknown[];
  closed: string[];
  limits: unknown[];
  document: Deferred<Response>;
  api: Deferred<Response>;
} {
  const closed: string[] = [];
  const options: unknown[] = [];
  const limits: unknown[] = [];
  const document = deferred<Response>();
  const api = deferred<Response>();
  const popup = {
    waitForResponse: (_matches: unknown, given: unknown) => {
      limits.push(given);
      return api.promise;
    },
    goto: (url: string, given: unknown) => {
      if (url === 'about:blank') {
        closed.push('window to a blank page');
        return Promise.resolve(null);
      }
      limits.push(given);
      return document.promise;
    },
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
  const context = {
    newPage: () => Promise.resolve(opener),
    close: () => {
      closed.push('context');
      return Promise.resolve();
    },
  } as unknown as BrowserContext;
  const targets = {
    newContext: (given: unknown) => {
      options.push(given);
      return Promise.resolve(context);
    },
  } as unknown as Pick<WorkerTargets, 'newContext'>;
  return { targets, options, closed, limits, document, api };
}

const TIMER_MS = 30_000;

async function settle(): Promise<void> {
  for (let turn = 0; turn < 20; turn++) await Promise.resolve();
}

describe('startWorker', () => {
  it('stays pending until the app has loaded and answered from its API, then gives the phases it took', async () => {
    const fake = fakeTargets();
    let ready: WorkerReady | undefined;
    const started = startWorker(fake.targets, 'http://app', TIMER_MS).then((value) => {
      ready = value;
    });
    fake.document.resolve(answerOf(120));
    await settle();
    expect(ready).toBeUndefined();

    fake.api.resolve(answerOf(340));
    await started;
    expect(ready?.firstAnswerMs).toBe(120);
    expect(ready?.firstApiAnswerMs).toBe(340);
    expect(ready?.loadMs).toBeGreaterThanOrEqual(0);
    expect(fake.options).toEqual([{ baseURL: 'http://app' }]);
  });

  it("closes its window during the start, but not its context, which stays with the worker's owner", async () => {
    const fake = fakeTargets();
    fake.document.resolve(answerOf(1));
    fake.api.resolve(answerOf(2));
    await startWorker(fake.targets, undefined, TIMER_MS);
    expect(fake.closed).toEqual(['opener', 'window to a blank page', 'window']);
  });

  it("fails with the error of an app that does not load, and leaves its context to the worker's owner", async () => {
    const fake = fakeTargets();
    fake.document.reject(new Error('net::ERR_CONNECTION_REFUSED'));
    const started = startWorker(fake.targets, 'http://app', TIMER_MS);
    await expect(started).rejects.toThrow('net::ERR_CONNECTION_REFUSED');
    expect(fake.closed).not.toContain('context');
  });

  it("gives the app the time that is left of the start's own timer, and no more", async () => {
    const fake = fakeTargets();
    fake.document.resolve(answerOf(1));
    fake.api.resolve(answerOf(2));
    await startWorker(fake.targets, undefined, TIMER_MS);
    const [load, answer] = fake.limits as { timeout: number }[];
    expect(load.timeout).toBe(answer.timeout);
    expect(load.timeout).toBeLessThanOrEqual(TIMER_MS * 0.8);
    expect(load.timeout).toBeGreaterThan(TIMER_MS * 0.7);
  });

  it('leaves its first load to the first test when the app has not answered in time, and still finishes', async () => {
    const fake = fakeTargets();
    const timeout = Object.assign(new Error('page.goto: Timeout 24000ms exceeded.'), { name: 'TimeoutError' });
    fake.document.reject(timeout);
    fake.api.reject(timeout);
    const ready = await startWorker(fake.targets, 'http://app', TIMER_MS);
    expect(ready.loadMs).toBeUndefined();
    expect(ready.firstAnswerMs).toBeUndefined();
    expect(ready.firstApiAnswerMs).toBeUndefined();
    expect(fake.closed).toEqual(['opener', 'window to a blank page', 'window']);
  });
});
