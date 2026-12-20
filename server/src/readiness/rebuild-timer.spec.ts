import { RebuildTimer } from './rebuild-timer';

describe('RebuildTimer', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  function setup(): { timer: RebuildTimer; watch: { on: boolean }; rebuilds: { count: number } } {
    const watch = { on: true };
    const rebuilds = { count: 0 };
    const timer = new RebuildTimer(
      60_000,
      () => watch.on,
      () => {
        rebuilds.count += 1;
        return Promise.resolve();
      },
    );
    return { timer, watch, rebuilds };
  }

  it('rebuilds every period while a watch exists', () => {
    const { timer, rebuilds } = setup();
    timer.start();
    jest.advanceTimersByTime(59_999);
    expect(rebuilds.count).toBe(0);
    jest.advanceTimersByTime(1);
    expect(rebuilds.count).toBe(1);
    jest.advanceTimersByTime(60_000);
    expect(rebuilds.count).toBe(2);
    timer.stop();
  });

  it('stops itself on the tick that finds no watch', () => {
    const { timer, watch, rebuilds } = setup();
    timer.start();
    watch.on = false;
    jest.advanceTimersByTime(180_000);
    expect(rebuilds.count).toBe(0);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('ends on stop', () => {
    const { timer, rebuilds } = setup();
    timer.start();
    timer.stop();
    jest.advanceTimersByTime(120_000);
    expect(rebuilds.count).toBe(0);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('starts no second timer', () => {
    const { timer, rebuilds } = setup();
    timer.start();
    timer.start();
    jest.advanceTimersByTime(60_000);
    expect(rebuilds.count).toBe(1);
    expect(jest.getTimerCount()).toBe(1);
    timer.stop();
  });
});
