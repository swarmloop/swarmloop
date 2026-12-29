import { EventEmitter } from 'node:events';
import { backgroundWork } from './core/runtime/background-work';
import { KeyedQueue } from './core/runtime/concurrency/keyed-queue';
import { closeOnStop } from './server-close';

function setup(closeResult: 'resolve' | 'reject' = 'resolve', leaveFails = false) {
  const entries: string[] = [];
  const codes: number[] = [];
  const emitter = new EventEmitter();
  let exited!: () => void;
  const exit = new Promise<void>((resolve) => {
    exited = resolve;
  });
  let started!: () => void;
  const closeStarted = new Promise<void>((resolve) => {
    started = resolve;
  });
  let settle!: () => void;
  const pending = new Promise<void>((resolve, reject) => {
    settle = () => (closeResult === 'resolve' ? resolve() : reject(new Error('db busy')));
  });
  const app = {
    close: () => {
      entries.push('close');
      started();
      return pending;
    },
  };
  const leave = async () => {
    entries.push('leave');
    await Promise.resolve();
    if (leaveFails) throw new Error('db down');
    entries.push('left');
  };
  const logger = {
    log: (message: string) => void entries.push(message),
    error: (message: string) => void entries.push(message),
  };
  const target = {
    on: (signal: NodeJS.Signals, listener: (signal: NodeJS.Signals) => void) =>
      emitter.on(signal, () => listener(signal)),
    exit: (code: number) => {
      codes.push(code);
      exited();
    },
  };
  closeOnStop(app, leave, logger, target);
  return { entries, codes, emitter, exit, settle, closeStarted };
}

describe('closeOnStop', () => {
  it('logs the signal, closes once and exits with 143 on SIGTERM', async () => {
    const { entries, codes, emitter, exit, settle } = setup();
    emitter.emit('SIGTERM');
    settle();
    await exit;
    expect(entries).toEqual(['Closing: SIGTERM', 'leave', 'left', 'close', 'Closed']);
    expect(codes).toEqual([143]);
  });

  it('closes the process owners after the app has closed: their work during the close runs, later work is refused', async () => {
    const queue = new KeyedQueue({ owner: 'ServerCloseProcessQueue', ownedByProcess: true });
    const { entries, emitter, exit, settle, closeStarted } = setup();
    emitter.emit('SIGTERM');
    await closeStarted;
    const during = queue.run('a', async () => void entries.push('process work'));
    settle();
    await exit;
    await during;
    expect(entries).toEqual(['Closing: SIGTERM', 'leave', 'left', 'close', 'process work', 'Closed']);
    await expect(queue.run('a', async () => 'late')).rejects.toThrow('ServerCloseProcessQueue is closed');
    expect(backgroundWork.left()).toEqual([]);
  });

  it('exits with 130 on SIGINT', async () => {
    const { codes, emitter, exit, settle } = setup();
    emitter.emit('SIGINT');
    settle();
    await exit;
    expect(codes).toEqual([130]);
  });

  it('starts nothing more on a second signal during the close', async () => {
    const { entries, codes, emitter, exit, settle } = setup();
    emitter.emit('SIGTERM');
    emitter.emit('SIGTERM');
    emitter.emit('SIGINT');
    settle();
    await exit;
    expect(entries.filter((entry) => entry === 'close')).toHaveLength(1);
    expect(entries.filter((entry) => entry === 'leave')).toHaveLength(1);
    expect(codes).toEqual([143]);
  });

  it('logs a close that throws and exits with 1', async () => {
    const { entries, codes, emitter, exit, settle } = setup('reject');
    emitter.emit('SIGTERM');
    settle();
    await exit;
    expect(entries).toEqual(['Closing: SIGTERM', 'leave', 'left', 'close', 'Close failed: db busy']);
    expect(codes).toEqual([1]);
  });

  it('logs a mark that fails to store and closes all the same', async () => {
    const { entries, codes, emitter, exit, settle } = setup('resolve', true);
    emitter.emit('SIGTERM');
    settle();
    await exit;
    expect(entries).toEqual(['Closing: SIGTERM', 'leave', 'Leave mark failed: db down', 'close', 'Closed']);
    expect(codes).toEqual([143]);
  });

  it('starts no close on SIGHUP or SIGSEGV', () => {
    const { entries, codes, emitter } = setup();
    emitter.emit('SIGHUP');
    emitter.emit('SIGSEGV');
    expect(entries).toEqual([]);
    expect(codes).toEqual([]);
  });
});
