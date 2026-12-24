import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import type { RunQueriesService } from './run-queries/run-queries.service';
import type { RunListRows } from './run-queries/run-list/rows';
import { FakeClock } from '../core/fake-clock.spec-helpers';
import { enteredBefore } from '../core/output/entered-marks';
import { LiveGateway } from './live.gateway';
import type { AuthService } from '../auth/sessions/auth.service';
import { LiveHub } from '../live/live.hub';
import { ContainerGate } from '../sandbox/containers/container-gate';
import {
  clientOf,
  noDone,
  noPush,
  noBacklogLive,
  noFacts,
  noWatches,
  noStats,
  rowsOf,
  runChanged,
  serverOf,
  summaryOf,
  usageOf,
} from './live.gateway.spec-helpers';

const auth = {} as AuthService;

describe('LiveGateway', () => {
  describe('what a publish costs', () => {
    async function publishOf(options: {
      connected: number;
      watched: string[];
      read?: (clock: FakeClock) => void;
      flow?: (clock: FakeClock) => void;
      parentKey?: string;
      seeded?: boolean;
    }) {
      jest.useFakeTimers();
      try {
        const clock = new FakeClock();
        const hub = new LiveHub();
        const runs = {
          list: jest.fn(),
          flowWithNotes: jest.fn(async (key: string) => {
            options.flow?.(clock);
            return { view: { key }, notes: new Map() };
          }),
          tasks: jest.fn(async () => ({ section: { taskLine: 'line' }, notes: new Map() })),
        };
        const rows = rowsOf([{ key: 'run-1' }]);
        rows.update.mockImplementation(async () => {
          options.read?.(clock);
          return { rows: [summaryOf({ key: 'run-1', parentKey: options.parentKey })], removed: [], read: ['run-1'] };
        });
        const gateway = new LiveGateway(
          hub,
          runs as unknown as RunQueriesService,
          auth,
          new ContainerGate(),
          rows as unknown as RunListRows,
          clock,
          usageOf([{ key: 'epic', tokens: 1, usd: 2, cpuPeak: 3, memPeak: 4 }]),
          noDone(),
          noPush(),
          noStats(),
          noBacklogLive(),
          noWatches(),
          noFacts(),
        );
        const sent: Array<{ room: string; entry: unknown }> = [];
        const server = serverOf(options.connected, options.watched, sent);
        gateway.server = server;
        gateway.onModuleInit();
        if (options.connected > 0) await gateway.handleConnection({ emit: jest.fn() } as never);
        if (options.seeded) {
          await gateway.watch(clientOf(), 'epic');
          sent.length = 0;
        }
        hub.changed(runChanged('run-1'));
        await jest.advanceTimersByTimeAsync(100);
        gateway.onModuleDestroy();
        return { rows, sent, emit: (server as unknown as { emit: jest.Mock }).emit };
      } finally {
        jest.useRealTimers();
      }
    }

    it('computes and emits nothing for the run list with no socket connected', async () => {
      const { rows, sent, emit } = await publishOf({ connected: 0, watched: ['run:run-1'] });
      expect(rows.read).not.toHaveBeenCalled();
      expect(emit).not.toHaveBeenCalled();
      expect(sent).toEqual([]);
    });

    it('names the live update as the callback it is blocked in', async () => {
      let entered: string | null = null;
      await publishOf({
        connected: 1,
        watched: [],
        read: () => {
          entered = enteredBefore(Date.now());
        },
      });
      expect(entered).toBe('live update run-1');
    });

    it('sends a flow only to a watched room', async () => {
      const unwatched = await publishOf({ connected: 1, watched: ['run:other'] });
      expect(unwatched.emit).not.toHaveBeenCalledWith('run', expect.anything());
      expect(unwatched.sent).toEqual([]);
      const watched = await publishOf({ connected: 1, watched: ['run:run-1'] });
      expect(watched.sent).toEqual([{ room: 'run:run-1', entry: { key: 'run-1', view: { key: 'run-1' } } }]);
    });

    it('logs a publish over one second with its duration, phases and runs read', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      try {
        await publishOf({ connected: 1, watched: [], read: (clock) => clock.advance(1000) });
        expect(warn).not.toHaveBeenCalled();
        await publishOf({ connected: 1, watched: [], read: (clock) => clock.advance(1500) });
        expect(warn).toHaveBeenCalledWith(
          'live update of run-1 took 1500 ms: send 0 ms, watches 0 ms, backlogs 0 ms, overview 0 ms; read runs run-1',
        );
      } finally {
        warn.mockRestore();
      }
    });

    it('logs a publish whose flow build takes over one second', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      try {
        await publishOf({ connected: 1, watched: ['run:run-1'], flow: (clock) => clock.advance(1500) });
        expect(warn).toHaveBeenCalledWith(
          'live update of run-1 took 1500 ms: send 1500 ms, watches 0 ms, backlogs 0 ms, overview 0 ms; read runs run-1',
        );
      } finally {
        warn.mockRestore();
      }
    });

    it('builds only the parent flow when only the parent room is watched', async () => {
      const { sent } = await publishOf({ connected: 1, watched: ['run:epic'], parentKey: 'epic', seeded: true });
      expect(sent).toEqual([
        {
          room: 'run:epic',
          entry: {
            key: 'epic',
            changed: { taskLine: 'line', metrics: { tokens: 1, usd: 2, cpuPeak: 3, memPeak: 4 } },
            removed: [],
          },
        },
      ]);
    });
  });
});
