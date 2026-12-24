import 'reflect-metadata';
import type { Socket } from 'socket.io-client';
import { DataSource } from 'typeorm';
import { meterDatabase } from '../api/database-meter.spec-helpers';
import { connect, delivered, fakeBatchTimer, newSocket, pass, watch } from './live-clients.spec-helpers';
import { buildScenario, stepSubtask, SUBTASK } from './live-pages-scenario.spec-helpers';
import { fakeHour } from './page-load.spec-helpers';
import { createTestApp, type TestApp } from './test-app';

const TZ = 60;

/** The reads of one run page, the panels and the readiness list, by the name of their message. */
const WATCHES: [string, unknown][] = [
  ['step', [{ key: SUBTASK, step: 'implement' }]],
  ['conversation', SUBTASK],
  ['brief', SUBTASK],
  ['figures', { tz: TZ }],
  ['readiness', {}],
];

type Heard = Map<string, unknown[]>;

describe('the watched reads of a run page', () => {
  let app: TestApp;
  const sockets: Socket[] = [];

  beforeEach(async () => {
    fakeBatchTimer();
    fakeHour();
    app = await createTestApp({ socket: true });
    await buildScenario(app);
    await app.settled();
  });

  afterEach(async () => {
    jest.useRealTimers();
    for (const socket of sockets.splice(0)) socket.close();
    await app.close();
    jest.restoreAllMocks();
  });

  /** A connected socket that records every message of the watched reads, by name. */
  async function open(): Promise<{ socket: Socket; heard: Heard }> {
    const socket = await newSocket(app, sockets);
    await connect(socket);
    const heard: Heard = new Map(WATCHES.map(([name]) => [name, []]));
    socket.onAny((event: string, ...args: unknown[]) => heard.get(event)?.push(args[0]));
    return { socket, heard };
  }

  async function watchAll(socket: Socket): Promise<void> {
    for (const [name, query] of WATCHES) await watch(socket, name, query);
  }

  it('gives a second socket the held view of each read with no statement, and equal to the first socket’s', async () => {
    const first = await open();
    await watchAll(first.socket);
    const meter = meterDatabase(app.app.get(DataSource));
    const second = await open();

    const joined = await meter.measure(() => watchAll(second.socket));

    expect(joined.sources).toEqual([]);
    for (const [name] of WATCHES) {
      expect(second.heard.get(name)).toHaveLength(1);
      expect(second.heard.get(name)?.[0]).toEqual(first.heard.get(name)?.[0]);
    }
  });

  it('serves both sockets of a page from one read, and sends each only the part a change wrote', async () => {
    const first = await open();
    await watchAll(first.socket);
    const meter = meterDatabase(app.app.get(DataSource));
    await stepSubtask(app, 'review');
    await pass();

    await stepSubtask(app, 'implement');
    const alone = await meter.measure(() => pass());
    await delivered();
    const second = await open();
    await watchAll(second.socket);
    for (const heard of [first.heard, second.heard]) for (const messages of heard.values()) messages.splice(1);
    await stepSubtask(app, 'review');
    await pass();
    await stepSubtask(app, 'implement');
    const together = await meter.measure(() => pass());
    await delivered();

    expect(together.sources).toHaveLength(alone.sources.length);
    const parts = (heard: Heard) => [...heard].map(([name, messages]) => [name, messages.slice(1)] as const);
    expect(parts(second.heard)).toEqual(parts(first.heard));
    const sent = parts(first.heard).filter(([, messages]) => messages.length > 0);
    expect(sent.map(([name]) => name).sort()).toEqual(['step']);
    for (const [, messages] of sent) {
      for (const message of messages) expect(message).not.toHaveProperty('part.view');
    }
  });
});
