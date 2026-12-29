import { flushPromises } from '../background-work.spec-helpers';
import { SharedBuilds } from './shared-builds';

/** A build the test settles itself; `started` counts how often it was started. */
function builder() {
  const pending: Array<{ resolve: (value: string) => void; reject: (error: Error) => void }> = [];
  const state = { started: 0 };
  const build = (): Promise<string> => {
    state.started += 1;
    return new Promise<string>((resolve, reject) => pending.push({ resolve, reject }));
  };
  return { build, state, pending };
}

describe('SharedBuilds', () => {
  it('gives two reads of one key while a build runs the same result from one build', async () => {
    const builds = new SharedBuilds<string>();
    const { build, state, pending } = builder();
    const first = builds.share('a', build);
    const second = builds.share('a', build);
    expect(second).toBe(first);
    pending[0].resolve('page');
    expect(await Promise.all([first, second])).toEqual(['page', 'page']);
    expect(state.started).toBe(1);
  });

  it('starts a new build for a read after the key moved, and keeps it when the old build ends later', async () => {
    const builds = new SharedBuilds<string>();
    const { build, state, pending } = builder();
    const old = builds.share('a', build);
    builds.moved('a');
    const fresh = builds.share('a', build);
    expect(fresh).not.toBe(old);
    expect(state.started).toBe(2);
    pending[0].resolve('old');
    await old;
    await flushPromises();
    expect(builds.share('a', build)).toBe(fresh);
    expect(state.started).toBe(2);
    pending[1].resolve('new');
    expect(await fresh).toBe('new');
  });

  it('builds again after a build ended, and after the key moved with nothing running', async () => {
    const builds = new SharedBuilds<string>();
    const { build, state, pending } = builder();
    const first = builds.share('a', build);
    pending[0].resolve('one');
    await first;
    await flushPromises();
    builds.moved('a');
    const second = builds.share('a', build);
    expect(second).not.toBe(first);
    pending[1].resolve('two');
    await second;
    await flushPromises();
    expect(builds.share('a', build)).not.toBe(second);
    expect(state.started).toBe(3);
  });

  it('gives a failed build to every reader of it and builds again for the next one', async () => {
    const builds = new SharedBuilds<string>();
    const { build, state, pending } = builder();
    const readers = [builds.share('a', build), builds.share('a', build)];
    pending[0].reject(new Error('read failed'));
    await expect(readers[0]).rejects.toThrow('read failed');
    await expect(readers[1]).rejects.toThrow('read failed');
    await flushPromises();
    const next = builds.share('a', build);
    expect(state.started).toBe(2);
    pending[1].resolve('ok');
    expect(await next).toBe('ok');
  });

  it('never shares a build between two keys', async () => {
    const builds = new SharedBuilds<string>();
    const { build, state, pending } = builder();
    const first = builds.share('a', build);
    const other = builds.share('b', build);
    expect(other).not.toBe(first);
    builds.moved('b');
    expect(builds.share('a', build)).toBe(first);
    expect(state.started).toBe(2);
    pending.forEach((entry) => entry.resolve('done'));
    await Promise.all([first, other]);
  });
});
