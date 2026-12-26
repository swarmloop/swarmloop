import 'reflect-metadata';
import { Logger, NotFoundException } from '@nestjs/common';
import type { AuthService } from '../auth/sessions/auth.service';
import { FakeClock } from '../core/fake-clock.spec-helpers';
import { backgroundWork } from '../core/runtime/background-work';
import { LiveHub } from '../live/live.hub';
import { LiveWatches } from '../live/watch-registry';
import { ContainerGate } from '../sandbox/containers/container-gate';
import { LiveGateway } from './live.gateway';
import {
  noBacklogLive,
  noDone,
  noFacts,
  noPush,
  noStats,
  noUsage,
  rowsOf,
  runChanged,
  runsHeld,
  runsOf,
  runsThrowing,
  serverOf,
  statsHeld,
  statsThrowing,
} from './live.gateway.spec-helpers';
import type { RunListRows } from './run-queries/run-list/rows';
import type { RunQueriesService } from './run-queries/run-queries.service';

/** A gateway over the registry; its runs are the ones given, and its Stats push answers as the one given. */
function gatewayOf(
  watches: LiveWatches,
  hub = new LiveHub(),
  auth: object = {},
  runs: RunQueriesService = { flow: jest.fn() } as unknown as RunQueriesService,
  stats = noStats(),
) {
  const gateway = new LiveGateway(
    hub,
    runs,
    auth as AuthService,
    new ContainerGate(),
    rowsOf([{ key: 'run-1' }]) as unknown as RunListRows,
    new FakeClock(),
    noUsage(),
    noDone(),
    noPush(),
    stats,
    noBacklogLive(),
    watches,
    noFacts(),
  );
  gateway.server = serverOf(1, []);
  return gateway;
}

/** A socket that keeps what the watched reads send it, and joins rooms as a socket does. */
function socketOf(id: string, login?: string) {
  const told: Array<[string, unknown]> = [];
  const client = {
    id,
    data: login === undefined ? {} : { login },
    rooms: new Set<string>(),
    join: async () => undefined,
    to: () => ({ emit: () => undefined }),
    emit: (name: string, entry: unknown) => told.push([name, entry]),
  };
  return {
    client: client as never,
    told: () => told.filter(([name]) => name !== 'server' && name !== 'runs' && name !== 'done'),
  };
}

/** A read that answers its query words and the login that asked. */
function define(watches: LiveWatches, name: string): void {
  watches.define(name, {
    first: (query, login) => Promise.resolve({ part: { view: { query, login } }, state: 0 }),
    next: () => Promise.resolve(null),
  });
}

describe('the watched reads of LiveGateway', () => {
  it('answers a watch with the whole view and the login its socket signed in with', async () => {
    const watches = new LiveWatches();
    define(watches, 'step');
    const gateway = gatewayOf(watches);
    const { client, told } = socketOf('a', 'ann');
    await gateway.handleConnection(client);
    expect(await gateway.watchStep(client, [{ key: 'run-1', step: 'plan' }])).toEqual({ answered: true });
    expect(told()).toEqual([
      ['step', { key: 'run-1', step: 'plan', part: { view: { query: { key: 'run-1', step: 'plan' }, login: 'ann' } } }],
    ]);
  });

  it('acknowledges a watch of an unknown run key as not answered, and sends nothing', async () => {
    const gateway = gatewayOf(new LiveWatches(), new LiveHub(), {}, runsThrowing(new NotFoundException()));
    const { client, told } = socketOf('a');
    expect(await gateway.watch(client, 'run-404')).toEqual({ answered: false });
    expect(told()).toEqual([]);
  });

  it('acknowledges a watch whose read throws as not answered, and logs the error', async () => {
    const logged = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    try {
      const gateway = gatewayOf(new LiveWatches(), new LiveHub(), {}, runsThrowing(new Error('the runs are down')));
      const { client } = socketOf('a');
      expect(await gateway.watch(client, 'run-1')).toEqual({ answered: false });
      expect(logged).toHaveBeenCalledWith('the runs are down');
    } finally {
      logged.mockRestore();
    }
  });

  it('acknowledges a watch the session may not see as not answered, and sends nothing', async () => {
    const watches = new LiveWatches();
    watches.define('figures', {
      first: () => Promise.resolve(null),
      next: () => Promise.resolve(null),
    });
    const gateway = gatewayOf(watches);
    const { client, told } = socketOf('a', 'ann');
    await gateway.handleConnection(client);
    expect(await gateway.watchFigures(client, { tz: 0 })).toEqual({ answered: false });
    expect(told()).toEqual([]);
  });

  it('acknowledges the watches that were answered as answered', async () => {
    const watches = new LiveWatches();
    define(watches, 'step');
    define(watches, 'readiness');
    const gateway = gatewayOf(watches, new LiveHub(), {}, runsOf({ 'run-1': { key: 'run-1' } }).service);
    const { client } = socketOf('a');
    await gateway.handleConnection(client);
    const plan = { key: 'run-1', step: 'plan' };
    const code = { key: 'run-1', step: 'code-review' };
    expect(await gateway.watchStep(client, [plan, code])).toEqual({ answered: true });
    expect(await gateway.watchReadiness(client, {})).toEqual({ answered: true });
    expect(await gateway.watch(client, 'run-1')).toEqual({ answered: true });
    expect(await gateway.overview(client, { range: 'week', tz: 0 })).toEqual({ answered: true });
    expect(await gateway.statsOf(client, { days: 7, tz: 0 })).toEqual({ answered: true });
  });

  it('acknowledges a Stats push that throws as not answered, and logs the error', async () => {
    const logged = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    try {
      const gateway = gatewayOf(new LiveWatches(), new LiveHub(), {}, undefined, statsThrowing(new Error('no stats')));
      const { client } = socketOf('a');
      expect(await gateway.statsOf(client, { days: 7, tz: 0 })).toEqual({ answered: false });
      expect(logged).toHaveBeenCalledWith('no stats');
    } finally {
      logged.mockRestore();
    }
  });

  it('keeps a flow watch and a Stats watch on the register until each is answered', async () => {
    const runs = runsHeld();
    const stats = statsHeld();
    const gateway = gatewayOf(new LiveWatches(), new LiveHub(), {}, runs.service, stats.push);
    const { client } = socketOf('a');

    const flowAck = gateway.watch(client, 'run-1');
    expect(backgroundWork.left()).toContain('LiveGateway');
    runs.release();
    expect(await flowAck).toEqual({ answered: true });
    await backgroundWork.settled();
    expect(backgroundWork.left()).toEqual([]);

    const statsAck = gateway.statsOf(client, { days: 7, tz: 0 });
    expect(backgroundWork.left()).toContain('LiveGateway');
    stats.release();
    expect(await statsAck).toEqual({ answered: true });
    await backgroundWork.settled();
    expect(backgroundWork.left()).toEqual([]);
  });

  it('answers each of the step queries of a socket with a whole view, stops them on [] and replaces them by a later list', async () => {
    const watches = new LiveWatches();
    define(watches, 'step');
    const gateway = gatewayOf(watches);
    const { client, told } = socketOf('a');
    await gateway.handleConnection(client);
    const plan = { key: 'run-1', step: 'plan' };
    const code = { key: 'run-1', step: 'code-review' };

    await gateway.watchStep(client, [plan, code]);
    expect(told().map(([, entry]) => (entry as typeof plan).step)).toEqual(['plan', 'code-review']);

    await gateway.watchStep(client, []);
    expect(watches.watching('step')).toBe(false);

    await gateway.watchStep(client, [plan]);
    await gateway.watchStep(client, [code]);
    expect(told().map(([, entry]) => (entry as typeof plan).step)).toEqual([
      'plan',
      'code-review',
      'plan',
      'code-review',
    ]);
    await watches.refresh('step', (query) => (query as typeof plan).step === 'plan');
    expect(told()).toHaveLength(4);
  });

  it('has no login for a socket that signed in with none', async () => {
    const watches = new LiveWatches();
    define(watches, 'readiness');
    const gateway = gatewayOf(watches);
    const { client, told } = socketOf('a');
    await gateway.handleConnection(client);
    await gateway.watchReadiness(client, {});
    expect(told()).toEqual([['readiness', { part: { view: { query: {}, login: null } } }]]);
  });

  it('keeps the login that auth resolved on the socket', async () => {
    const check = jest.fn().mockResolvedValue({ allowed: true, actor: 'ann', via: 'session', session: null });
    const gateway = gatewayOf(new LiveWatches(), new LiveHub(), { check });
    let middleware!: (socket: unknown, next: (error?: Error) => void) => void;
    gateway.afterInit({ use: (fn: typeof middleware) => (middleware = fn) } as never);
    const socket = { handshake: { headers: {} }, data: {} as { login?: string } };
    await new Promise<Error | undefined>((resolve) => middleware(socket, resolve));
    expect(socket.data.login).toBe('ann');
  });

  it('stops a watch on a null query, and every runs view on an empty list', async () => {
    const watches = new LiveWatches();
    define(watches, 'figures');
    define(watches, 'runs');
    const gateway = gatewayOf(watches);
    const { client, told } = socketOf('a');
    await gateway.handleConnection(client);
    await gateway.watchFigures(client, { tz: 0 });
    await gateway.watchRuns(client, [{ part: 'active' }, { part: 'done' }]);
    expect(told().map(([name]) => name)).toEqual(['figures']);
    expect(watches.watching('figures')).toBe(true);
    expect(watches.watching('runs')).toBe(true);
    expect(await gateway.watchFigures(client, null)).toEqual({ answered: true });
    expect(await gateway.watchRuns(client, [])).toEqual({ answered: true });
    expect(watches.watching('figures')).toBe(false);
    expect(watches.watching('runs')).toBe(false);
    expect(told().map(([name]) => name)).toEqual(['figures']);
  });

  it('starts the conversation and the brief watch of a run key and stops each on null', async () => {
    const watches = new LiveWatches();
    define(watches, 'conversation');
    define(watches, 'brief');
    const gateway = gatewayOf(watches);
    const { client, told } = socketOf('a');
    await gateway.handleConnection(client);
    await gateway.watchConversation(client, 'run-1');
    await gateway.watchBrief(client, 'run-1');
    expect(told().map(([name]) => name)).toEqual(['conversation', 'brief']);
    expect(watches.watching('conversation')).toBe(true);
    expect(watches.watching('brief')).toBe(true);
    await gateway.watchConversation(client, null);
    await gateway.watchBrief(client, null);
    expect(watches.watching('conversation')).toBe(false);
    expect(watches.watching('brief')).toBe(false);
  });

  it('forgets the watches of a socket that disconnects', async () => {
    const watches = new LiveWatches();
    define(watches, 'remote');
    const gateway = gatewayOf(watches);
    const { client } = socketOf('a');
    await gateway.handleConnection(client);
    await gateway.watchRemote(client, {});
    expect(watches.watching('remote')).toBe(true);
    gateway.handleDisconnect(client);
    expect(watches.watching('remote')).toBe(false);
  });

  it('sends a command of no run that ended to the sockets of its actor only, as a part, until destroy', async () => {
    const hub = new LiveHub();
    const gateway = gatewayOf(new LiveWatches(), hub);
    const ann = socketOf('a', 'ann');
    const bob = socketOf('b', 'bob');
    await gateway.handleConnection(ann.client);
    await gateway.handleConnection(bob.client);
    gateway.onModuleInit();
    const view = {
      commandId: 'one',
      type: 'remote-refresh' as const,
      state: 'succeeded' as const,
      value: null,
      error: null,
    };
    hub.commandEnded({ actor: 'ann', view });
    expect(ann.told()).toEqual([['command', { commandId: 'one', part: { view } }]]);
    expect(bob.told()).toEqual([]);
    await gateway.onModuleDestroy();
    hub.commandEnded({ actor: 'ann', view });
    expect(ann.told()).toHaveLength(1);
  });

  it('gives each batch of changes to the registry', async () => {
    jest.useFakeTimers();
    try {
      const watches = new LiveWatches();
      const onBatch = jest.spyOn(watches, 'onBatch');
      const hub = new LiveHub();
      const gateway = gatewayOf(watches, hub);
      gateway.onModuleInit();
      hub.changed(runChanged('run-1'));
      await jest.advanceTimersByTimeAsync(100);
      await gateway.onModuleDestroy();
      expect(onBatch).toHaveBeenCalledWith([runChanged('run-1')], []);
    } finally {
      jest.useRealTimers();
    }
  });
});
