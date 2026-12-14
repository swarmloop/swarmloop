import type { Browser, BrowserContext } from '@playwright/test';
import { describe, expect, it } from 'vitest';
import { WorkerTargets } from './worker-targets.spec-helpers';

function fakeBrowser(): { browser: Browser; options: unknown[]; closed: string[] } {
  const options: unknown[] = [];
  const closed: string[] = [];
  const browser = {
    newContext: (given: unknown) => {
      options.push(given);
      const name = `context ${options.length}`;
      return Promise.resolve({
        close: () => {
          closed.push(name);
          return Promise.resolve();
        },
      } as unknown as BrowserContext);
    },
  } as unknown as Browser;
  return { browser, options, closed };
}

describe('WorkerTargets', () => {
  it('opens each context through the browser with the options given', async () => {
    const fake = fakeBrowser();
    const targets = new WorkerTargets(fake.browser);
    await targets.newContext({ baseURL: 'http://one' });
    await targets.newContext({ baseURL: 'http://two' });
    expect(fake.options).toEqual([{ baseURL: 'http://one' }, { baseURL: 'http://two' }]);
  });

  it('closes nothing until closeAll', async () => {
    const fake = fakeBrowser();
    const targets = new WorkerTargets(fake.browser);
    await targets.newContext({});
    await targets.newContext({});
    expect(fake.closed).toEqual([]);
  });

  it('closeAll closes every context it opened, in the order they were opened', async () => {
    const fake = fakeBrowser();
    const targets = new WorkerTargets(fake.browser);
    await targets.newContext({});
    await targets.newContext({});
    await targets.newContext({});
    await targets.closeAll();
    expect(fake.closed).toEqual(['context 1', 'context 2', 'context 3']);
    await targets.closeAll();
    expect(fake.closed).toHaveLength(3);
  });

  it('closeAll goes on past a context whose browser is no longer connected, and fails on any other close error', async () => {
    const closed: string[] = [];
    const gone = { browser: () => ({ isConnected: () => false }), close: () => Promise.reject(new Error('closed')) };
    const live = (name: string, fails: boolean) => ({
      browser: () => ({ isConnected: () => true }),
      close: () => {
        closed.push(name);
        return fails ? Promise.reject(new Error(`${name} failed`)) : Promise.resolve();
      },
    });
    const contexts = [gone, live('second', false), live('third', true)];
    let next = 0;
    const browser = {
      newContext: () => Promise.resolve(contexts[next++] as unknown as BrowserContext),
    } as unknown as Browser;
    const targets = new WorkerTargets(browser);
    for (let index = 0; index < contexts.length; index++) await targets.newContext({});
    await expect(targets.closeAll()).rejects.toThrow('third failed');
    expect(closed).toEqual(['second', 'third']);
  });
});
