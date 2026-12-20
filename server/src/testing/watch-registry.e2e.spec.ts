import 'reflect-metadata';
import type { Socket } from 'socket.io-client';
import { LiveWatches } from '../live/watch-registry';
import { fakeBatchTimer, newSocket, watch } from './live-clients.spec-helpers';
import { createTestApp, type TestApp } from './test-app';

describe('a watched read over a real socket', () => {
  let app: TestApp;
  const sockets: Socket[] = [];

  beforeEach(async () => {
    fakeBatchTimer();
    app = await createTestApp({ socket: true });
    app.app.get(LiveWatches).define('readiness', {
      first: (_query, login) => Promise.resolve({ part: { view: { login } }, state: 0 }),
      next: () => Promise.resolve(null),
    });
  });

  afterEach(async () => {
    for (const socket of sockets.splice(0)) socket.close();
    await app.close();
  });

  /** Returns when the registry has been told to forget something. */
  function forgotten(watches: LiveWatches): Promise<void> {
    const forget = watches.forget.bind(watches);
    return new Promise<void>((resolve) => {
      jest.spyOn(watches, 'forget').mockImplementationOnce((...args) => {
        forget(...args);
        resolve();
      });
    });
  }

  async function connected(): Promise<Socket> {
    const socket = await newSocket(app, sockets);
    await new Promise<void>((resolve, reject) => {
      socket.once('connect', () => resolve());
      socket.once('connect_error', reject);
      socket.connect();
    });
    return socket;
  }

  it('answers a watch with the whole view for the login of the socket, and stops on null and on disconnect', async () => {
    const watches = app.app.get(LiveWatches);
    const socket = await connected();

    expect(await watch(socket, 'readiness', {})).toEqual({ part: { view: { login: 'person' } } });
    expect(watches.watching('readiness')).toBe(true);

    let stopped = forgotten(watches);
    socket.emit('readiness', null);
    await stopped;
    expect(watches.watching('readiness')).toBe(false);

    await watch(socket, 'readiness', {});
    expect(watches.watching('readiness')).toBe(true);
    stopped = forgotten(watches);
    socket.close();
    await stopped;
    expect(watches.watching('readiness')).toBe(false);
  });
});
