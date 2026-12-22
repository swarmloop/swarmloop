import { backgroundWork } from '../core/runtime/background-work';
import { markTestStart, settleAll } from './settle-wait';

describe('settleAll', () => {
  afterEach(() => {
    backgroundWork.abandon();
    jest.useRealTimers();
  });

  it('names the owner left when the limit has run out, even while fake timers are on', async () => {
    jest.useFakeTimers();
    // A limit of zero has run out at once: the wait gives up on its real timer, which fake timers do not stop.
    markTestStart(0);
    backgroundWork.owner('StuckOwner').track(new Promise<void>(() => undefined));

    await expect(settleAll()).rejects.toThrow('still running: StuckOwner');
  });

  it('resolves when the register holds no work', async () => {
    markTestStart(0);

    await expect(settleAll()).resolves.toBeUndefined();
  });
});
