import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import type { RunQueriesService } from './run-queries/run-queries.service';
import type { RunListRows } from './run-queries/run-list/rows';
import type { BacklogLive } from './backlogs/backlog-live';
import { FakeClock } from '../core/fake-clock.spec-helpers';
import { allowHandshake, LiveGateway } from './live.gateway';
import type { AuthService } from '../auth/sessions/auth.service';
import { LiveHub } from '../live/live.hub';
import { LiveWatches } from '../live/watch-registry';
import type { LiveChange } from '../live/change';
import { ContainerGate } from '../sandbox/containers/container-gate';
import {
  clientOf,
  doneOf,
  noDone,
  noPush,
  noBacklogLive,
  noFacts,
  noWatches,
  noStats,
  statsPushOf,
  pushOf,
  noUsage,
  backlogWritten,
  rowsOf,
  runChanged,
  runsOf,
  serverOf,
  usageOf,
} from './live.gateway.spec-helpers';
import type { DoneLatelyItem } from '../contract/views/overview/done';
import type { StatsPush } from './stats/push';
import { currentOperations, onOperationEnd, type OperationReport } from '../core/runtime/operation';

const auth = {} as AuthService;

describe('LiveGateway', () => {
  it('logs a live update that fails', async () => {
    jest.useFakeTimers();
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    try {
      const hub = new LiveHub();
      const runs = { list: jest.fn(), flow: jest.fn() };
      const rows = { update: jest.fn().mockRejectedValue(new Error('boom')) };
      const gateway = new LiveGateway(
        hub,
        runs as unknown as RunQueriesService,
        auth,
        new ContainerGate(),
        rows as unknown as RunListRows,
        new FakeClock(),
        noUsage(),
        noDone(),
        noPush(),
        noStats(),
        noBacklogLive(),
        noWatches(),
        noFacts(),
      );
      gateway.server = serverOf(1, []);
      gateway.onModuleInit();
      hub.changed(runChanged('run-1'));
      await jest.advanceTimersByTimeAsync(100);
      gateway.onModuleDestroy();
      expect(error).toHaveBeenCalledWith('boom');
    } finally {
      jest.useRealTimers();
      error.mockRestore();
    }
  });

  describe('a live log line', () => {
    function logTo(watched: string[]) {
      const hub = new LiveHub();
      const gateway = new LiveGateway(
        hub,
        {} as unknown as RunQueriesService,
        auth,
        new ContainerGate(),
        {} as unknown as RunListRows,
        new FakeClock(),
        noUsage(),
        noDone(),
        noPush(),
        noStats(),
        noBacklogLive(),
        noWatches(),
        noFacts(),
      );
      const sent: Array<{ room: string; entry: unknown }> = [];
      gateway.server = serverOf(1, watched, sent);
      gateway.onModuleInit();
      const entry = { key: 'run-1', step: 'plan', line: 'hello' };
      hub.log(entry);
      gateway.onModuleDestroy();
      return { sent, entry };
    }

    it('is encoded for nobody when no socket watches the run', () => {
      expect(logTo([]).sent).toEqual([]);
    });

    it('arrives in the room of the run when a socket watches it', () => {
      const { sent, entry } = logTo(['run:run-1']);
      expect(sent).toEqual([{ room: 'run:run-1', entry }]);
    });
  });

  describe('a change to a subtask', () => {
    const figures = { tokens: 7, usd: 0.7, cpuPeak: 1, memPeak: 2 };
    async function publish(watchedRooms: string[]) {
      jest.useFakeTimers();
      try {
        const hub = new LiveHub();
        const { service, built, tasked } = runsOf(
          { 'run-1': { key: 'run-1', metrics: { tokens: 0, usd: 0, cpuPeak: 0, memPeak: 0, status: 'running' } } },
          { 'run-1': { tasks: [{ key: 'run-1-a' }] } },
        );
        const rows = rowsOf([{ key: 'run-1-a', parentKey: 'run-1' }, { key: 'run-1' }]);
        const gateway = new LiveGateway(
          hub,
          service,
          auth,
          new ContainerGate(),
          rows as unknown as RunListRows,
          new FakeClock(),
          usageOf([
            { key: 'run-1-a', ...figures },
            { key: 'run-1', ...figures },
          ]),
          noDone(),
          noPush(),
          noStats(),
          noBacklogLive(),
          noWatches(),
          noFacts(),
        );
        const sent: Array<{ room: string; entry: unknown }> = [];
        gateway.server = serverOf(1, watchedRooms, sent);
        gateway.onModuleInit();
        if (watchedRooms.length > 0) {
          await gateway.watch(clientOf(), 'run-1');
          sent.length = 0;
          built.length = 0;
        }
        hub.changed(runChanged('run-1-a'));
        await jest.advanceTimersByTimeAsync(100);
        gateway.onModuleDestroy();
        return { sent, built, tasked };
      } finally {
        jest.useRealTimers();
      }
    }

    it('also publishes the flow of its parent run when someone watches the parent', async () => {
      const { sent, built, tasked } = await publish(['run:run-1']);
      expect(built).toEqual([]);
      expect(tasked).toEqual(['run-1']);
      expect(sent).toEqual([
        {
          room: 'run:run-1',
          entry: {
            key: 'run-1',
            changed: { metrics: { ...figures, status: 'running' }, tasks: [{ key: 'run-1-a' }] },
            removed: [],
          },
        },
      ]);
    });

    it('builds no parent flow when nobody watches the parent', async () => {
      const { sent, tasked } = await publish([]);
      expect(sent).toEqual([]);
      expect(tasked).toEqual([]);
    });
  });

  describe('watch', () => {
    it('sends the flow of a run to the socket that watches it', async () => {
      const gateway = new LiveGateway(
        new LiveHub(),
        {
          flowWithNotes: jest.fn(async (key: string) => ({ view: { key }, notes: new Map() })),
        } as unknown as RunQueriesService,
        auth,
        new ContainerGate(),
        {} as RunListRows,
        new FakeClock(),
        noUsage(),
        noDone(),
        noPush(),
        noStats(),
        noBacklogLive(),
        noWatches(),
        noFacts(),
      );
      const joined: string[] = [];
      const told: Array<[string, unknown]> = [];
      gateway.server = {
        to: () => ({ emit: (name: string, entry: unknown) => told.push([name, entry]) }),
      } as unknown as LiveGateway['server'];
      const client = {
        rooms: new Set<string>(),
        join: async (name: string) => joined.push(name),
        emit: (name: string, entry: unknown) => told.push([name, entry]),
        to: () => ({ emit: () => undefined }),
      };
      await gateway.watch(client as never, 'run-1');
      expect(joined).toEqual(['run:run-1']);
      expect(told).toEqual([['flow', { key: 'run-1', view: { key: 'run-1' } }]]);
    });
  });

  it('sends a backlog entry to every socket, and stops after destroy', () => {
    const hub = new LiveHub();
    const gateway = new LiveGateway(
      hub,
      {} as unknown as RunQueriesService,
      auth,
      new ContainerGate(),
      {} as RunListRows,
      new FakeClock(),
      noUsage(),
      noDone(),
      noPush(),
      noStats(),
      noBacklogLive(),
      noWatches(),
      noFacts(),
    );
    const sent: unknown[] = [];
    gateway.server = {
      emit: (name: string, entry: unknown) => sent.push([name, entry]),
    } as unknown as LiveGateway['server'];
    gateway.onModuleInit();
    const entry = { backlog: 'shop', turn: { status: 'running' as const, reason: '', nextTryAt: null } };
    hub.backlog(entry);
    gateway.onModuleDestroy();
    hub.backlog(entry);
    expect(sent).toEqual([['backlog', entry]]);
  });

  it('sends one backlog event per backlog of a batch that holds a backlog change and a run change', async () => {
    jest.useFakeTimers();
    try {
      const hub = new LiveHub();
      const backlogLive = {
        parts: async (batch: { changes: unknown[]; backlogChanges: Array<{ backlog: string }> }) =>
          batch.backlogChanges.map((change) => ({ backlog: change.backlog, summary: { name: change.backlog } })),
      };
      const gateway = new LiveGateway(
        hub,
        { flow: jest.fn() } as unknown as RunQueriesService,
        auth,
        new ContainerGate(),
        rowsOf([{ key: 'run-1' }]) as unknown as RunListRows,
        new FakeClock(),
        noUsage(),
        noDone(),
        noPush(),
        noStats(),
        backlogLive as unknown as BacklogLive,
        noWatches(),
        noFacts(),
      );
      const server = serverOf(1, []);
      gateway.server = server;
      gateway.onModuleInit();

      hub.changed(runChanged('run-1'));
      hub.backlogChanged(backlogWritten('shop'));
      hub.backlogChanged(backlogWritten('lab'));
      await jest.advanceTimersByTimeAsync(100);
      gateway.onModuleDestroy();

      const emitted = (server.emit as jest.Mock).mock.calls.filter(([name]) => name === 'backlog');
      expect(emitted).toEqual([
        ['backlog', { backlog: 'shop', summary: { name: 'shop' } }],
        ['backlog', { backlog: 'lab', summary: { name: 'lab' } }],
      ]);
    } finally {
      jest.useRealTimers();
    }
  });

  it("runs a socket's first reads in one live operation named 'live connect'", async () => {
    const ended: OperationReport[] = [];
    const stop = onOperationEnd((report) => ended.push(report));
    const rows = rowsOf([]);
    let open: unknown[] = [];
    rows.read.mockImplementation(() => {
      open = currentOperations().map((operation) => [operation.kind, operation.name]);
      return Promise.resolve({ view: { runs: [] } });
    });
    try {
      const gateway = new LiveGateway(
        new LiveHub(),
        {} as unknown as RunQueriesService,
        auth,
        new ContainerGate(),
        rows as unknown as RunListRows,
        new FakeClock(),
        noUsage(),
        noDone(),
        noPush(),
        noStats(),
        noBacklogLive(),
        noWatches(),
        noFacts(),
      );
      await gateway.handleConnection({ emit: jest.fn() } as never);
    } finally {
      stop();
    }
    expect(open).toEqual([['live', 'live connect']]);
    expect(ended.map(({ kind, name }) => [kind, name])).toEqual([['live', 'live connect']]);
  });

  describe('server pause', () => {
    function gatewayOn(gate: ContainerGate) {
      const gateway = new LiveGateway(
        new LiveHub(),
        { list: jest.fn().mockResolvedValue({ runs: [] }) } as unknown as RunQueriesService,
        auth,
        gate,
        rowsOf([]) as unknown as RunListRows,
        new FakeClock(),
        noUsage(),
        noDone(),
        noPush(),
        noStats(),
        noBacklogLive(),
        noWatches(),
        noFacts(),
      );
      const sent: unknown[] = [];
      gateway.server = {
        emit: (name: string, state: unknown) => sent.push([name, state]),
      } as unknown as LiveGateway['server'];
      return { gateway, sent };
    }

    it('tells a connecting client whether the server is paused', async () => {
      const gate = new ContainerGate();
      const { gateway } = gatewayOn(gate);
      const told: unknown[] = [];
      const client = { emit: (name: string, state: unknown) => told.push([name, state]) };
      await gateway.handleConnection(client as never);
      gate.pause();
      await gateway.handleConnection(client as never);
      expect(told.filter((entry) => (entry as string[])[0] === 'server')).toEqual([
        ['server', { part: { view: { paused: false } } }],
        ['server', { part: { view: { paused: true } } }],
      ]);
    });

    it('tells every client when the pause changes, and stops after destroy', () => {
      const gate = new ContainerGate();
      const { gateway, sent } = gatewayOn(gate);
      gateway.onModuleInit();
      gate.pause();
      gate.resume();
      gateway.onModuleDestroy();
      gate.pause();
      expect(sent).toEqual([
        ['server', { part: { view: { paused: true } } }],
        ['server', { part: { view: { paused: false } } }],
      ]);
    });
  });

  describe('the run list', () => {
    function gatewayWith(runsList: Parameters<typeof rowsOf>[0], connected: number) {
      const hub = new LiveHub();
      const rows = rowsOf(runsList);
      /** The changes each batch handed to the watched reads. */
      const batches: LiveChange[][] = [];
      const watches = new LiveWatches();
      watches.connect({ id: 'probe-socket', login: null, emit: () => undefined });
      watches.define('probe', {
        first: async () => null,
        next: async () => null,
        heeds: (changes) => {
          batches.push(changes);
          return false;
        },
      });
      const gateway = new LiveGateway(
        hub,
        { flow: jest.fn() } as unknown as RunQueriesService,
        auth,
        new ContainerGate(),
        rows as unknown as RunListRows,
        new FakeClock(),
        noUsage(),
        noDone(),
        noPush(),
        noStats(),
        noBacklogLive(),
        watches,
        noFacts(),
      );
      const server = serverOf(connected, []);
      gateway.server = server;
      gateway.onModuleInit();
      void watches.watch('probe-socket', 'probe', {});
      return { hub, gateway, rows, batches, emit: (server as unknown as { emit: jest.Mock }).emit };
    }

    it('a connecting socket gets the pause state and no run list, which a watch of `runs` answers', async () => {
      const { gateway } = gatewayWith([{ key: 'run-1' }], 1);
      const told: Array<[string, unknown]> = [];
      await gateway.handleConnection({ emit: (name: string, entry: unknown) => told.push([name, entry]) } as never);
      gateway.onModuleDestroy();
      expect(told.map(([name]) => name)).not.toContain('runs');
      expect(told.find(([name]) => name === 'server')?.[1]).toEqual({ part: { view: { paused: false } } });
    });

    it('twenty changed and spend events for five runs within 100 ms give the watched reads one batch of run changes for those five runs', async () => {
      jest.useFakeTimers();
      try {
        const keys = ['run-1', 'run-2', 'run-3', 'run-4', 'run-5'];
        const { hub, gateway, rows, batches } = gatewayWith(
          [...keys, 'run-6'].map((key) => ({ key })),
          1,
        );
        await gateway.handleConnection({ emit: () => undefined } as never);
        for (let n = 0; n < 10; n += 1) {
          hub.changed(runChanged(keys[n % 5]));
          hub.log({ key: keys[n % 5], step: 'implement', body: '', usage: { tokensIn: n + 1, tokensOut: 0, usd: 0 } });
        }
        await jest.advanceTimersByTimeAsync(100);
        gateway.onModuleDestroy();
        expect(batches).toHaveLength(1);
        expect([...new Set(batches[0].map((change) => change.key))]).toEqual(keys);
        expect(rows.update).toHaveBeenCalledTimes(1);
      } finally {
        jest.useRealTimers();
      }
    });

    it('a spend with no other change of the run is a run change in the batch the watched reads hear', async () => {
      jest.useFakeTimers();
      try {
        const { hub, gateway, batches } = gatewayWith([{ key: 'run-1' }, { key: 'run-2' }], 1);
        await gateway.handleConnection({ emit: () => undefined } as never);
        hub.log({ key: 'run-2', step: 'implement', body: '', usage: { tokensIn: 5, tokensOut: 0, usd: 1 } });
        await jest.advanceTimersByTimeAsync(100);
        gateway.onModuleDestroy();
        expect(batches).toEqual([[{ kind: 'run', key: 'run-2', columns: ['spentUsd'] }]]);
      } finally {
        jest.useRealTimers();
      }
    });
  });

  it('drops a pending update when it is destroyed', async () => {
    jest.useFakeTimers();
    try {
      const hub = new LiveHub();
      const rows = rowsOf([]);
      const gateway = new LiveGateway(
        hub,
        { flow: jest.fn() } as unknown as RunQueriesService,
        auth,
        new ContainerGate(),
        rows as unknown as RunListRows,
        new FakeClock(),
        noUsage(),
        noDone(),
        noPush(),
        noStats(),
        noBacklogLive(),
        noWatches(),
        noFacts(),
      );
      gateway.server = serverOf(1, []);
      gateway.onModuleInit();
      hub.changed(runChanged('run-1'));
      gateway.onModuleDestroy();
      await jest.advanceTimersByTimeAsync(100);
      expect(rows.read).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  describe('handshake host', () => {
    const decide = (host: string | undefined) => {
      let allowed: boolean | undefined;
      allowHandshake({ headers: { host } }, (_error, ok) => (allowed = ok));
      return allowed;
    };

    it('refuses a foreign Origin and accepts a panel Origin or none', () => {
      const decideOrigin = (origin: string | undefined) => {
        let allowed: boolean | undefined;
        allowHandshake({ headers: { host: '127.0.0.1:3920', origin } }, (_error, ok) => (allowed = ok));
        return allowed;
      };
      expect(decideOrigin('https://evil.example')).toBe(false);
      expect(decideOrigin('http://localhost:3921')).toBe(true);
      expect(decideOrigin(undefined)).toBe(true);
    });

    it('refuses a foreign Host and accepts the own hosts', () => {
      expect(decide('evil.example:3920')).toBe(false);
      expect(decide(undefined)).toBe(false);
      expect(decide('127.0.0.1:3920')).toBe(true);
      expect(decide('localhost:3920')).toBe(true);
    });
  });

  describe('login', () => {
    function connect(check: AuthService['check'], headers: Record<string, string>) {
      const gateway = new LiveGateway(
        new LiveHub(),
        {} as RunQueriesService,
        { check } as unknown as AuthService,
        new ContainerGate(),
        {} as RunListRows,
        new FakeClock(),
        noUsage(),
        noDone(),
        noPush(),
        noStats(),
        noBacklogLive(),
        noWatches(),
        noFacts(),
      );
      let middleware!: (socket: unknown, next: (error?: Error) => void) => void;
      gateway.afterInit({ use: (fn: typeof middleware) => (middleware = fn) } as never);
      return new Promise<Error | undefined>((resolve) => middleware({ handshake: { headers }, data: {} }, resolve));
    }

    it('refuses a socket without a session or token and takes one with', async () => {
      const check = jest.fn(async ({ cookie }: { cookie?: string }) => ({
        allowed: cookie === 'swarmloop_session=abc',
        actor: null,
        via: null,
        session: null,
        token: null,
      }));
      expect((await connect(check, {}))?.message).toBe('log in first');
      expect(await connect(check, { cookie: 'swarmloop_session=abc' })).toBeUndefined();
    });
  });

  describe('overview', () => {
    function setup(done: DoneLatelyItem[] = [], stats: StatsPush = noStats()) {
      const hub = new LiveHub();
      const rows = rowsOf([{ key: 'run-1' }]);
      const { push, watched, refreshed, refreshedChanges, refreshedBacklog, forgotten } = pushOf();
      const gateway = new LiveGateway(
        hub,
        { flow: jest.fn() } as unknown as RunQueriesService,
        auth,
        new ContainerGate(),
        rows as unknown as RunListRows,
        new FakeClock(),
        noUsage(),
        doneOf(done).service,
        push,
        stats,
        noBacklogLive(),
        noWatches(),
        noFacts(),
      );
      gateway.server = serverOf(1, []);
      gateway.onModuleInit();
      return { hub, gateway, watched, refreshed, refreshedChanges, refreshedBacklog, forgotten };
    }

    it('answers a query at once', async () => {
      const { gateway, watched } = setup();
      const client = { id: 'a' } as never;

      await gateway.overview(client, { range: '30d', tz: -60 });

      expect(watched).toEqual([{ socket: 'a', query: { range: '30d', tz: -60 } }]);
      gateway.onModuleDestroy();
    });

    it('forgets a socket that says it shows no Overview any more', async () => {
      const { gateway, watched, forgotten } = setup();
      const client = { id: 'a' } as never;

      await gateway.overview(client, { range: 'day', tz: 0 });
      await gateway.overview(client, null);

      expect(watched).toHaveLength(1);
      expect(forgotten).toEqual(['a']);
      gateway.onModuleDestroy();
    });

    it('asks for each query to be answered again where it sends Done lately, and forgets a socket that leaves', async () => {
      jest.useFakeTimers();
      try {
        const { hub, gateway, refreshed, refreshedChanges, forgotten } = setup();
        await gateway.handleConnection({ emit: jest.fn() } as never);

        hub.changed(runChanged('run-1'));
        await jest.advanceTimersByTimeAsync(100);
        gateway.handleDisconnect({ id: 'a' } as never);
        gateway.onModuleDestroy();

        expect(refreshed).toEqual([expect.objectContaining({ runs: [expect.objectContaining({ key: 'run-1' })] })]);
        expect(refreshedChanges).toEqual([[runChanged('run-1')]]);
        expect(forgotten).toEqual(['a']);
      } finally {
        jest.useRealTimers();
      }
    });

    it('hands a run change and a backlog change of one window to the Overview in one refresh', async () => {
      jest.useFakeTimers();
      try {
        const { hub, gateway, refreshed, refreshedChanges, refreshedBacklog } = setup();
        await gateway.handleConnection({ emit: jest.fn() } as never);

        hub.changed(runChanged('run-1'));
        hub.backlogChanged(backlogWritten());
        await jest.advanceTimersByTimeAsync(100);
        gateway.onModuleDestroy();

        expect(refreshed).toHaveLength(1);
        expect(refreshedChanges).toEqual([[runChanged('run-1')]]);
        expect(refreshedBacklog).toEqual([[backlogWritten()]]);
      } finally {
        jest.useRealTimers();
      }
    });

    it('asks the Overview to answer again for a backlog change alone', async () => {
      jest.useFakeTimers();
      try {
        const { hub, gateway, refreshed, refreshedChanges, refreshedBacklog } = setup();
        await gateway.handleConnection({ emit: jest.fn() } as never);

        hub.backlogChanged(backlogWritten());
        await jest.advanceTimersByTimeAsync(100);
        gateway.onModuleDestroy();

        expect(refreshed).toHaveLength(1);
        expect(refreshedChanges).toEqual([[]]);
        expect(refreshedBacklog).toEqual([[backlogWritten()]]);
      } finally {
        jest.useRealTimers();
      }
    });

    describe('stats', () => {
      function statsSetup() {
        const stats = statsPushOf();
        return { ...setup([], stats.push), ...stats };
      }

      it('hands a query to the Stats push, and a new one in place of the one before', async () => {
        const { gateway, watched } = statsSetup();
        const client = { id: 'a' } as never;

        await gateway.statsOf(client, { days: 7, tz: -60 });
        await gateway.statsOf(client, { days: 30, tz: -60 });

        expect(watched).toEqual([
          { socket: 'a', query: { days: 7, tz: -60 } },
          { socket: 'a', query: { days: 30, tz: -60 } },
        ]);
        gateway.onModuleDestroy();
      });

      it('forgets a socket that says it shows no Stats any more, and one that leaves', async () => {
        const { gateway, watched, forgotten } = statsSetup();

        await gateway.statsOf({ id: 'a' } as never, null);
        gateway.handleDisconnect({ id: 'b' } as never);

        expect(watched).toEqual([]);
        expect(forgotten).toEqual(['a', 'b']);
        gateway.onModuleDestroy();
      });

      it('hands the changes of a window to the Stats push in one refresh', async () => {
        jest.useFakeTimers();
        try {
          const { hub, gateway, refreshed } = statsSetup();
          await gateway.handleConnection({ emit: jest.fn() } as never);

          hub.changed(runChanged('run-1'));
          hub.backlogChanged(backlogWritten());
          await jest.advanceTimersByTimeAsync(100);
          gateway.onModuleDestroy();

          expect(refreshed).toEqual([{ changes: [runChanged('run-1')], backlogChanges: [backlogWritten()] }]);
        } finally {
          jest.useRealTimers();
        }
      });

      it('hands a spend to no Stats refresh: no stored figure moved', async () => {
        jest.useFakeTimers();
        try {
          const { hub, gateway, refreshed } = statsSetup();
          await gateway.handleConnection({ emit: jest.fn() } as never);

          hub.log({ key: 'run-1', step: 'implement', body: '', usage: { tokensIn: 1, tokensOut: 0, usd: 0.1 } });
          await jest.advanceTimersByTimeAsync(100);
          gateway.onModuleDestroy();

          expect(refreshed).toEqual([]);
        } finally {
          jest.useRealTimers();
        }
      });
    });
  });
});
