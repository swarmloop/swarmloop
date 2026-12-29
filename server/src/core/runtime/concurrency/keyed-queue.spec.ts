import { backgroundWork } from '../background-work';
import { flushPromises, gate } from '../background-work.spec-helpers';
import { KeyedQueue } from './keyed-queue';

describe('KeyedQueue', () => {
  it('runs the work of one key one at a time, in call order, and the work of other keys without waiting', async () => {
    const queue = new KeyedQueue();
    const events: string[] = [];
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const first = queue.run('a', async () => {
      events.push('first start');
      await gate;
      events.push('first end');
    });
    const second = queue.run('a', async () => {
      events.push('second');
    });
    await queue.run('b', async () => {
      events.push('other key');
    });
    expect(events).toEqual(['first start', 'other key']);
    release();
    await Promise.all([first, second]);
    expect(events).toEqual(['first start', 'other key', 'first end', 'second']);
  });

  it('returns the result, and a failed work does not block the next', async () => {
    const queue = new KeyedQueue();
    const failed = queue.run('a', () => Promise.reject(new Error('no')));
    const next = queue.run('a', () => Promise.resolve(7));
    await expect(failed).rejects.toThrow('no');
    await expect(next).resolves.toBe(7);
  });

  it('keeps no record of a key once its last work is done', async () => {
    const queue = new KeyedQueue();
    const work = queue.run('a', () => Promise.resolve());
    expect(queue.pending()).toBe(1);
    await work;
    await new Promise((resolve) => setImmediate(resolve));
    expect(queue.pending()).toBe(0);
  });

  it('takes a key of any type', async () => {
    const queue = new KeyedQueue<number>();
    const events: number[] = [];
    await Promise.all([1, 2, 3].map((n) => queue.run(7, async () => void events.push(n))));
    expect(events).toEqual([1, 2, 3]);
  });

  it('idle resolves once the work of every key has ended, and also when a work failed', async () => {
    const queue = new KeyedQueue();
    const events: string[] = [];
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const slow = queue.run('a', async () => {
      await gate;
      events.push('a');
    });
    const failed = queue.run('b', () => Promise.reject(new Error('no')));
    const idle = backgroundWork.settled().then(() => events.push('idle'));
    await expect(failed).rejects.toThrow('no');
    expect(events).toEqual([]);
    release();
    await Promise.all([slow, idle]);
    expect(events).toEqual(['a', 'idle']);
  });

  describe('close', () => {
    it('waits for work queued on a key during the close, then refuses work on any key, naming the owner', async () => {
      const queue = new KeyedQueue({ owner: 'ClosingQueue' });
      const workDone = gate();
      const events: string[] = [];
      const closing = queue.close().then(() => events.push('closed'));
      void queue.run('a', async () => {
        await workDone.passed;
        events.push('work');
      });
      await flushPromises();
      expect(events).toEqual([]);
      workDone.open();
      await closing;
      expect(events).toEqual(['work', 'closed']);
      const ran = jest.fn(async () => 'ran');
      await expect(queue.run('a', ran)).rejects.toThrow('ClosingQueue is closed');
      await expect(queue.run('b', ran)).rejects.toThrow('ClosingQueue is closed');
      expect(ran).not.toHaveBeenCalled();
    });

    it('refuses a call that a held section started and that makes its call after the close', async () => {
      const queue = new KeyedQueue({ owner: 'ClosingReentrant', reentrant: true });
      const after = gate();
      const ran = jest.fn(async () => 'ran');
      let late: Promise<string> = Promise.resolve('');
      await queue.run('a', async () => {
        late = after.passed.then(() => queue.run('a', ran));
        late.catch(() => undefined);
      });
      await queue.close();
      after.open();
      await expect(late).rejects.toThrow('ClosingReentrant is closed');
      expect(ran).not.toHaveBeenCalled();
    });

    it('is closed by the process, not by an app, when it is owned by the process', async () => {
      const queue = new KeyedQueue({ owner: 'ProcessQueue', ownedByProcess: true });
      await expect(queue.run('a', async () => 'runs')).resolves.toBe('runs');
      await backgroundWork.closeProcessOwners();
      await expect(queue.run('a', async () => 'late')).rejects.toThrow('ProcessQueue is closed');
    });
  });

  describe('reentrant', () => {
    it('runs a nested run of the same key at once instead of waiting for itself', async () => {
      const queue = new KeyedQueue({ reentrant: true });
      const result = await queue.run('a', () => queue.run('a', () => Promise.resolve('inner')));
      expect(result).toBe('inner');
    });

    it('does not run a nested run at once in a queue that is not reentrant', async () => {
      const queue = new KeyedQueue();
      const events: string[] = [];
      let nested: Promise<void> = Promise.resolve();
      await queue.run('a', async () => {
        nested = queue.run('a', async () => void events.push('nested'));
        events.push('outer');
      });
      await nested;
      expect(events).toEqual(['outer', 'nested']);
    });

    it('runs nested runs on two keys inside each other', async () => {
      const queue = new KeyedQueue({ reentrant: true });
      const result = await queue.run('a', () =>
        queue.run('b', () => queue.run('a', () => queue.run('b', () => Promise.resolve('deep')))),
      );
      expect(result).toBe('deep');
    });

    it('still queues the other callers of a held key', async () => {
      const queue = new KeyedQueue({ reentrant: true });
      const events: string[] = [];
      let release: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => (release = resolve));
      const holder = queue.run('a', async () => {
        await gate;
        await queue.run('a', async () => void events.push('inner'));
        events.push('holder end');
      });
      const other = queue.run('a', async () => void events.push('other'));
      release();
      await Promise.all([holder, other]);
      expect(events).toEqual(['inner', 'holder end', 'other']);
    });

    it('makes detached work started in a held section wait once the holder has ended', async () => {
      const queue = new KeyedQueue({ reentrant: true });
      const events: string[] = [];
      let release: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => (release = resolve));
      let startDetached: () => void = () => undefined;
      const detachedGate = new Promise<void>((resolve) => (startDetached = resolve));
      let detached: Promise<void> = Promise.resolve();
      const holder = queue.run('a', async () => {
        detached = (async () => {
          await detachedGate;
          await queue.run('a', async () => void events.push('detached'));
        })();
        await gate;
      });
      const other = queue.run('a', async () => {
        events.push('other start');
        await Promise.resolve();
        events.push('other end');
      });
      release();
      await holder;
      startDetached();
      await Promise.all([other, detached]);
      expect(events).toEqual(['other start', 'other end', 'detached']);
    });

    it('keeps the register waiting for a nested run that outlives its held section', async () => {
      const queue = new KeyedQueue({ reentrant: true });
      const events: string[] = [];
      let release: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => (release = resolve));
      await queue.run('a', async () => {
        void queue.run('a', async () => {
          await gate;
          events.push('nested');
        });
      });
      const idle = backgroundWork.settled().then(() => events.push('idle'));
      for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
      expect(events).toEqual([]);
      release();
      await idle;
      expect(events).toEqual(['nested', 'idle']);
    });

    it('releases the key when its work throws, and keeps no record', async () => {
      const queue = new KeyedQueue({ reentrant: true });
      const failed = queue.run('a', () => Promise.reject(new Error('boom')));
      const next = queue.run('a', () => Promise.resolve('next'));
      await expect(failed).rejects.toThrow('boom');
      await expect(next).resolves.toBe('next');
      await backgroundWork.settled();
      expect(queue.pending()).toBe(0);
    });
  });
});
