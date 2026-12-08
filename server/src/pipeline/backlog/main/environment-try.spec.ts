import { Logger } from '@nestjs/common';
import type { CheckoutService } from '../../../steps/shared/git-work/checkout.service';
import { MainEnvironmentTry, type MainImageBuild } from './environment-try';

/** Lets the work the tries started run until it waits on the spec: every microtask done. */
const started = () => new Promise<void>((resolve) => setImmediate(resolve));

/** A try whose fetch and build the spec ends itself: `finish` answers the oldest build that waits, `fail` refuses it. */
function tries(options: { fetch?: Error } = {}) {
  const built: string[][] = [];
  const open: { resolve: () => void; reject: (error: Error) => void }[] = [];
  const checkouts = {
    mainOf: async (name: string, owner: string | null) => {
      if (options.fetch) throw options.fetch;
      return { path: `/checkouts/${name}`, ref: `origin/main-of-${owner}` };
    },
  } as unknown as CheckoutService;
  const images: MainImageBuild = {
    buildAt: (repo, path, ref) => {
      built.push([repo, path, ref]);
      return new Promise<void>((resolve, reject) => open.push({ resolve, reject }));
    },
  };
  const attempt = new MainEnvironmentTry(checkouts, images);
  return {
    built,
    attempt,
    finish: async () => {
      open.shift()?.resolve();
      await started();
    },
    fail: async (error: Error) => {
      open.shift()?.reject(error);
      await started();
    },
  };
}

describe('MainEnvironmentTry', () => {
  let warn: jest.SpyInstance;

  beforeEach(() => {
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    warn.mockRestore();
  });

  it('starts a try and answers at once with no result, then gives its result once it has ended', async () => {
    const { built, attempt, finish } = tries();
    expect(attempt.attempt('web', 'ada')).toBeNull();
    await started();
    expect(attempt.attempt('web', 'ada')).toBeNull();
    await finish();
    expect(built).toEqual([['web', '/checkouts/web', 'origin/main-of-ada']]);
    expect(attempt.attempt('web', 'ada')).toBe(true);
  });

  it('gives a result once, and starts the next try only when asked again', async () => {
    const { built, attempt, finish } = tries();
    attempt.attempt('web', 'ada');
    await started();
    await finish();
    expect(attempt.attempt('web', 'ada')).toBe(true);
    expect(built).toHaveLength(1);
    expect(attempt.attempt('web', 'ada')).toBeNull();
    await started();
    expect(built).toHaveLength(2);
    await finish();
  });

  it('runs one try at a time for a repository, and one for each repository', async () => {
    const { built, attempt, finish } = tries();
    attempt.attempt('web', 'ada');
    attempt.attempt('web', 'ada');
    attempt.attempt('api', 'ada');
    await started();
    expect(built.map(([repo]) => repo)).toEqual(['web', 'api']);
    await finish();
    await finish();
  });

  it('gives false and logs the whole error when the image build fails', async () => {
    const { attempt, fail } = tries();
    attempt.attempt('web', 'ada');
    await started();
    await fail(new Error('registry unreachable\nsecond line'));
    expect(attempt.attempt('web', 'ada')).toBe(false);
    expect(warn).toHaveBeenCalledWith(
      'the environment of web does not build on main: registry unreachable\nsecond line',
    );
  });

  it('gives false when the fetch of main fails', async () => {
    const { built, attempt } = tries({ fetch: new Error('fetch failed') });
    attempt.attempt('web', 'ada');
    await attempt.onModuleDestroy();
    expect(attempt.attempt('web', 'ada')).toBe(false);
    expect(built).toEqual([]);
  });

  it('waits for a running try when the module closes', async () => {
    const { attempt, finish } = tries();
    attempt.attempt('web', 'ada');
    await started();
    let closed = false;
    const closing = attempt.onModuleDestroy().then(() => {
      closed = true;
    });
    await started();
    expect(closed).toBe(false);
    await finish();
    await closing;
    expect(closed).toBe(true);
  });
});
