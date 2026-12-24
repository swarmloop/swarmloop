import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import type { AuthService } from '../auth/sessions/auth.service';
import { FakeClock } from '../core/fake-clock.spec-helpers';
import { LiveHub } from '../live/live.hub';
import { ContainerGate } from '../sandbox/containers/container-gate';
import { LiveGateway } from './live.gateway';
import {
  clientOf,
  noDone,
  noPush,
  noBacklogLive,
  noUsage,
  noFacts,
  noWatches,
  noStats,
  backlogWritten,
  rowsOf,
  runChanged,
  runsOf,
  serverOf,
  summaryOf,
  usageOf,
} from './live.gateway.spec-helpers';
import type { RunListRows } from './run-queries/run-list/rows';
import type { RunQueriesService } from './run-queries/run-queries.service';

/** What a gateway builds and sends for a scenario: the flows it built, and what each room and every socket got. */
async function scenario(act: (hub: LiveHub) => void, options: { watched?: string[] } = {}) {
  jest.useFakeTimers();
  try {
    const hub = new LiveHub();
    const built: string[] = [];
    const runs = {
      flowWithNotes: async (key: string) => {
        built.push(key);
        return { view: { key }, notes: new Map() };
      },
    };
    const gateway = new LiveGateway(
      hub,
      runs as unknown as RunQueriesService,
      {} as AuthService,
      new ContainerGate(),
      rowsOf([{ key: 'run-1' }]) as unknown as RunListRows,
      new FakeClock(),
      noUsage(),
      noDone(),
      noPush(),
      noStats(),
      noBacklogLive(),
      noWatches(),
      noFacts(),
    );
    const toRooms: Array<{ room: string; entry: unknown }> = [];
    const server = serverOf(1, options.watched ?? ['run:run-1'], toRooms);
    gateway.server = server;
    gateway.onModuleInit();
    act(hub);
    await jest.advanceTimersByTimeAsync(100);
    gateway.onModuleDestroy();
    const emitted = (server as unknown as { emit: jest.Mock }).emit.mock.calls as Array<[string, unknown]>;
    return { built, toRooms, emitted };
  } finally {
    jest.useRealTimers();
  }
}

describe('what the gateway builds and sends for one change', () => {
  it('builds no flow for a log line', async () => {
    const { built, toRooms, emitted } = await scenario((hub) =>
      hub.log({ key: 'run-1', step: 'implement', at: 0, text: 'hello' }),
    );
    expect(built).toEqual([]);
    expect(emitted).toEqual([]);
    expect(toRooms).toEqual([{ room: 'run:run-1', entry: { key: 'run-1', step: 'implement', at: 0, text: 'hello' } }]);
  });

  it('takes a spend as a change of the run: its room gets the page, and no usage event goes to any socket', async () => {
    const { built, emitted } = await scenario((hub) =>
      hub.log({ key: 'run-1', step: 'implement', body: '', usage: { tokensIn: 10, tokensOut: 20, usd: 0.5 } }),
    );
    expect(built).toEqual(['run-1']);
    expect(emitted).toEqual([]);
  });

  it('builds the page of a run once for the spends and changes of one batch', async () => {
    const { built, emitted } = await scenario((hub) => {
      hub.log({ key: 'run-1', step: 'implement', body: '', usage: { tokensIn: 1, tokensOut: 0, usd: 0.1 } });
      hub.changed(runChanged('run-1'));
      hub.log({ key: 'run-1', step: 'implement', body: '', usage: { tokensIn: 2, tokensOut: 0, usd: 0.2 } });
    });
    expect(built).toEqual(['run-1']);
    expect(emitted).toEqual([]);
  });

  it('builds no flow for a spend of a run no socket watches', async () => {
    const { built } = await scenario(
      (hub) => hub.log({ key: 'run-1', step: 'implement', body: '', usage: { tokensIn: 1, tokensOut: 0, usd: 0.1 } }),
      { watched: ['run:other'] },
    );
    expect(built).toEqual([]);
  });
});

describe('what the gateway sends to the room of an epic', () => {
  const figures = { tokens: 1, usd: 2, cpuPeak: 3, memPeak: 4 };
  const page = { key: 'epic', metrics: figures };

  /** An epic page that its room already has, then a change of the given keys. */
  async function epicScenario(act: (hub: LiveHub) => void, section: object) {
    jest.useFakeTimers();
    try {
      const hub = new LiveHub();
      const { service, built, tasked } = runsOf({ epic: page }, { epic: section });
      const rows = rowsOf([{ key: 'sub-1', parentKey: 'epic' }, { key: 'sub-2', parentKey: 'epic' }, { key: 'epic' }]);
      const gateway = new LiveGateway(
        hub,
        service,
        {} as AuthService,
        new ContainerGate(),
        rows as unknown as RunListRows,
        new FakeClock(),
        usageOf([{ key: 'epic', ...figures }]),
        noDone(),
        noPush(),
        noStats(),
        noBacklogLive(),
        noWatches(),
        noFacts(),
      );
      const toRooms: Array<{ room: string; entry: unknown }> = [];
      const server = serverOf(1, ['run:epic'], toRooms);
      gateway.server = server;
      gateway.onModuleInit();
      await gateway.handleConnection({ emit: jest.fn() } as never);
      await gateway.watch(clientOf(), 'epic');
      toRooms.length = 0;
      built.length = 0;
      act(hub);
      await jest.advanceTimersByTimeAsync(100);
      gateway.onModuleDestroy();
      const emitted = (server as unknown as { emit: jest.Mock }).emit.mock.calls as Array<[string, unknown]>;
      return { built, tasked, toRooms, emitted };
    } finally {
      jest.useRealTimers();
    }
  }

  it('builds no parent flow for a subtask change, sends no row event and gives the parent room its task section', async () => {
    const { built, tasked, toRooms, emitted } = await epicScenario((hub) => hub.changed(runChanged('sub-1')), {
      taskLine: 'one running',
    });
    expect(built).toEqual([]);
    expect(tasked).toEqual(['epic']);
    expect(emitted).toEqual([]);
    expect(toRooms).toEqual([
      { room: 'run:epic', entry: { key: 'epic', changed: { taskLine: 'one running' }, removed: [] } },
    ]);
  });

  it('builds the task section once for two subtasks of one parent that change in one batch', async () => {
    const { built, tasked, toRooms } = await epicScenario(
      (hub) => {
        hub.changed(runChanged('sub-1'));
        hub.changed(runChanged('sub-2'));
      },
      { taskLine: 'two running' },
    );
    expect(built).toEqual([]);
    expect(tasked).toEqual(['epic']);
    expect(toRooms).toHaveLength(1);
  });

  it('sends nothing when the view stays equal, for a subtask change and for a change of the parent itself', async () => {
    const subtask = await epicScenario((hub) => hub.changed(runChanged('sub-1')), {});
    expect(subtask.toRooms).toEqual([]);
    const parent = await epicScenario((hub) => hub.changed(runChanged('epic')), {});
    expect(parent.built).toEqual(['epic']);
    expect(parent.toRooms).toEqual([]);
  });

  it('gives the room of the epic its own changed parts and its task section', async () => {
    const { built, tasked } = await epicScenario(
      (hub) => {
        hub.changed(runChanged('epic'));
        hub.changed(runChanged('sub-1'));
      },
      { taskLine: 'one running' },
    );
    expect(built).toEqual(['epic']);
    expect(tasked).toEqual(['epic']);
  });
});

describe('the slow line of a live update', () => {
  const ROW_PHASES = ['wait log', 'eta table', 're-read', 'documents', 'states', 'waits', 'spend', 'assemble'];

  it('writes one line with the time of every phase and the runs read', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.useFakeTimers();
    try {
      const clock = new FakeClock();
      const hub = new LiveHub();
      const rows = rowsOf([{ key: 'run-1' }]);
      rows.update.mockImplementation(async (_keys, phases) => {
        ROW_PHASES.forEach((name, index) => phases.add(name, index + 1));
        clock.advance(1500);
        return { rows: [summaryOf({ key: 'run-1', state: 'done' })], removed: [], read: ['run-1', 'epic'] };
      });
      const gateway = new LiveGateway(
        hub,
        { flowWithNotes: async (key: string) => ({ view: { key }, notes: new Map() }) } as unknown as RunQueriesService,
        {} as AuthService,
        new ContainerGate(),
        rows as unknown as RunListRows,
        clock,
        usageOf([]),
        noDone(),
        noPush(),
        noStats(),
        noBacklogLive(),
        noWatches(),
        noFacts(),
      );
      gateway.server = serverOf(1, []);
      gateway.onModuleInit();
      await gateway.handleConnection({ emit: jest.fn() } as never);
      hub.changed(runChanged('run-1'));
      await jest.advanceTimersByTimeAsync(100);
      gateway.onModuleDestroy();
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(
        'live update of run-1 took 1500 ms: wait log 1 ms, eta table 2 ms, re-read 3 ms, documents 4 ms, states 5 ms, ' +
          'waits 6 ms, spend 7 ms, assemble 8 ms, send 0 ms, watches 0 ms, backlogs 0 ms, done lately 0 ms, overview 0 ms; read runs run-1, epic',
      );
    } finally {
      jest.useRealTimers();
      warn.mockRestore();
    }
  });

  it('reads no rows for a batch that is only Done lately due', async () => {
    jest.useFakeTimers();
    try {
      const hub = new LiveHub();
      const rows = rowsOf([{ key: 'run-1' }]);
      const gateway = new LiveGateway(
        hub,
        {} as unknown as RunQueriesService,
        {} as AuthService,
        new ContainerGate(),
        rows as unknown as RunListRows,
        new FakeClock(),
        usageOf([]),
        noDone(),
        noPush(),
        noStats(),
        noBacklogLive(),
        noWatches(),
        noFacts(),
      );
      gateway.server = serverOf(1, []);
      gateway.onModuleInit();
      await gateway.handleConnection({ emit: jest.fn() } as never);
      rows.read.mockClear();
      hub.backlogChanged(backlogWritten());
      await jest.advanceTimersByTimeAsync(100);
      gateway.onModuleDestroy();
      expect(rows.read).not.toHaveBeenCalled();
      expect(rows.update).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });
});
