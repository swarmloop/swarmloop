import { EventEmitter } from 'events';
import { PassThrough, Readable } from 'stream';
import { feedTar, TarFeedTimeout, type TarChild } from './tar-feed';

class FakeChild extends EventEmitter implements TarChild {
  readonly stdin = new PassThrough();
  readonly stderr = new PassThrough();
  killed = 0;
  readonly received: Promise<string>;

  constructor() {
    super();
    this.received = new Promise((resolve) => {
      let text = '';
      this.stdin.on('data', (chunk: Buffer) => (text += chunk.toString()));
      this.stdin.on('end', () => resolve(text));
    });
  }

  kill(): boolean {
    this.killed += 1;
    return true;
  }
}

describe('feedTar', () => {
  it('sends the tar to the child and reports its exit code and error output', async () => {
    const child = new FakeChild();
    const fed = feedTar(child, Readable.from(['tar bytes']), 1000, () => Promise.resolve());
    expect(await child.received).toBe('tar bytes');
    child.stderr.write('warning');
    child.emit('close', 0);
    expect(await fed).toEqual({ code: 0, stderr: 'warning', pipeError: null });
  });

  it('reports a child that failed without waiting for the rest of the tar', async () => {
    const child = new FakeChild();
    const fed = feedTar(child, new Readable({ read() {} }), 1000, () => Promise.resolve());
    child.stderr.write('no such directory');
    await new Promise((resolve) => setImmediate(resolve));
    child.emit('close', 1);
    expect(await fed).toEqual({ code: 1, stderr: 'no such directory', pipeError: null });
  });

  it('kills a child that does not end in time, runs stop and rejects with the timeout', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    try {
      const child = new FakeChild();
      let stopped = false;
      const fed = feedTar(child, new Readable({ read() {} }), 5000, () => Promise.resolve((stopped = true))).catch(
        (caught: unknown) => caught,
      );
      jest.advanceTimersByTime(5000);
      expect(await fed).toBeInstanceOf(TarFeedTimeout);
      expect(child.killed).toBe(1);
      expect(stopped).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });

  it('rejects with the error of a child that cannot start', async () => {
    const child = new FakeChild();
    const fed = feedTar(child, Readable.from([]), 1000, () => Promise.resolve());
    child.emit('error', new Error('spawn docker ENOENT'));
    await expect(fed).rejects.toThrow('spawn docker ENOENT');
  });

  it('rejects at once for a child with no input', async () => {
    const child = Object.assign(new FakeChild(), { stdin: null }) as unknown as TarChild;
    await expect(feedTar(child, Readable.from([]), 1000, () => Promise.resolve())).rejects.toThrow('no input');
  });
});
