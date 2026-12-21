import type * as ReadsBusy from './reads-busy';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/** A fresh module per test, so each test starts with no reads in flight and the app not started. */
async function load(): Promise<typeof ReadsBusy> {
  vi.resetModules();
  return import('./reads-busy');
}

const busy = (): string | null => document.documentElement.getAttribute('aria-busy');

beforeEach(() => {
  document.documentElement.removeAttribute('aria-busy');
});

describe('the busy mark of the document', () => {
  it('stays on until the app has started, even with no read in flight', async () => {
    const { reportRead } = await load();
    expect(busy()).toBeNull();

    reportRead('api', { delta: 1 });
    reportRead('api', { delta: -1 });

    expect(busy()).toBe('true');
  });

  it('is on while a source has a read in flight, and off once every read ended after the app started', async () => {
    const { reportRead, appStarted } = await load();
    appStarted();
    expect(busy()).toBeNull();

    reportRead('queries', { level: 1 });
    expect(busy()).toBe('true');

    reportRead('queries', { level: 0 });
    expect(busy()).toBeNull();
  });

  it('stays on while api, watches and queries overlap, until the last of them ends', async () => {
    const { reportRead, appStarted } = await load();
    appStarted();

    reportRead('api', { delta: 1 });
    reportRead('watches', { level: 2 });
    reportRead('queries', { level: 1 });
    reportRead('api', { delta: -1 });
    reportRead('queries', { level: 0 });
    expect(busy()).toBe('true');

    reportRead('watches', { level: 0 });
    expect(busy()).toBeNull();
  });

  it('lets a level replace the earlier level of its source', async () => {
    const { reportRead, appStarted } = await load();
    appStarted();

    reportRead('watches', { level: 3 });
    reportRead('watches', { level: 1 });
    expect(busy()).toBe('true');

    reportRead('watches', { level: 0 });
    expect(busy()).toBeNull();
  });

  it('never takes a delta count below zero', async () => {
    const { reportRead, appStarted } = await load();
    appStarted();

    reportRead('api', { delta: -1 });
    reportRead('api', { delta: 1 });
    expect(busy()).toBe('true');

    reportRead('api', { delta: -1 });
    expect(busy()).toBeNull();
  });
});
