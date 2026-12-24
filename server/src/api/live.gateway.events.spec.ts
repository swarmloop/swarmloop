import 'reflect-metadata';
import type { RunQueriesService } from './run-queries/run-queries.service';
import type { RunListRows } from './run-queries/run-list/rows';
import { FakeClock } from '../core/fake-clock.spec-helpers';
import { LiveGateway } from './live.gateway';
import type { AuthService } from '../auth/sessions/auth.service';
import { LiveHub } from '../live/live.hub';
import { LiveWatches } from '../live/watch-registry';
import type { StepEvent } from '../contract/steps/step-events';
import { ContainerGate } from '../sandbox/containers/container-gate';
import { noBacklogLive, noDone, noFacts, noPush, noStats, noUsage } from './live.gateway.spec-helpers';

const auth = {} as AuthService;

describe('LiveGateway events', () => {
  function stored(seq: number, step: string, attemptId = 'attempt-1', kind = 'attempt.finished'): StepEvent {
    return {
      payloadVersion: 1,
      eventId: `event-${seq}`,
      runId: 1,
      attemptId,
      step,
      seq,
      occurredAt: '2026-01-01T00:00:00.000Z',
      parentSpanId: null,
      kind,
      route: 'ok',
      summary: 'done',
    } as StepEvent;
  }

  function setup() {
    const hub = new LiveHub();
    const watches = new LiveWatches();
    const gateway = new LiveGateway(
      hub,
      { list: jest.fn(), flow: jest.fn() } as unknown as RunQueriesService,
      auth,
      new ContainerGate(),
      {} as RunListRows,
      new FakeClock(),
      noUsage(),
      noDone(),
      noPush(),
      noStats(),
      noBacklogLive(),
      watches,
      noFacts(),
    );
    const sent: Array<{ room: string; entry: unknown }> = [];
    gateway.server = {
      to: (room: string) => ({ emit: (_name: string, entry: unknown) => sent.push({ room, entry }) }),
    } as unknown as LiveGateway['server'];
    gateway.onModuleInit();
    return { hub, gateway, sent, watches };
  }

  it('sends one message per run window and step, with the events of that step appended in seq order', () => {
    jest.useFakeTimers();
    try {
      const { hub, gateway, sent } = setup();
      hub.appended({ key: 'run-1', events: [stored(2, 'implement')] });
      jest.advanceTimersByTime(200);
      hub.appended({ key: 'run-1', events: [stored(4, 'implement'), stored(3, 'commit')] });
      expect(sent).toEqual([]);
      jest.advanceTimersByTime(300);
      expect(sent).toEqual([
        {
          room: 'run:run-1',
          entry: {
            key: 'run-1',
            step: 'implement',
            part: { appended: [stored(2, 'implement'), stored(4, 'implement')] },
          },
        },
        { room: 'run:run-1', entry: { key: 'run-1', step: 'commit', part: { appended: [stored(3, 'commit')] } } },
      ]);
      hub.appended({ key: 'run-1', events: [stored(5, 'implement')] });
      jest.advanceTimersByTime(500);
      expect(sent).toHaveLength(3);
      expect(sent[2].entry).toEqual({
        key: 'run-1',
        step: 'implement',
        part: { appended: [stored(5, 'implement')] },
      });
      gateway.onModuleDestroy();
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps two runs apart', () => {
    jest.useFakeTimers();
    try {
      const { hub, gateway, sent } = setup();
      hub.appended({ key: 'run-a', events: [stored(3, 'implement')] });
      hub.appended({ key: 'run-b', events: [stored(9, 'commit')] });
      jest.advanceTimersByTime(500);
      expect(sent.map((each) => each.room)).toEqual(['run:run-a', 'run:run-b']);
      gateway.onModuleDestroy();
    } finally {
      jest.useRealTimers();
    }
  });

  it('refreshes only the transcript watches of the run, step and attempt that appended', async () => {
    jest.useFakeTimers();
    try {
      const { hub, gateway, watches } = setup();
      const asked: string[] = [];
      watches.define('transcript', {
        first: () => Promise.resolve({ part: { items: [] }, state: 0 }),
        next: (query) => {
          asked.push(JSON.stringify(query));
          return Promise.resolve(null);
        },
      });
      const queries = [
        { key: 'run-1', step: 'implement', attempt: 'attempt-1' },
        { key: 'run-1', step: 'implement', attempt: 'attempt-2' },
        { key: 'run-1', step: 'commit', attempt: 'attempt-1' },
        { key: 'run-2', step: 'implement', attempt: 'attempt-1' },
      ];
      queries.forEach((query, index) => {
        watches.connect({ id: `socket-${index}`, login: null, emit: () => undefined });
      });
      await Promise.all(queries.map((query, index) => watches.watch(`socket-${index}`, 'transcript', query)));
      hub.appended({ key: 'run-1', events: [stored(1, 'implement')] });
      await jest.advanceTimersByTimeAsync(500);
      expect(asked).toEqual([JSON.stringify(queries[0])]);
      await gateway.onModuleDestroy();
    } finally {
      jest.useRealTimers();
    }
  });

  it('reads the step view again only for the run and steps that started or finished a command or started an attempt', async () => {
    jest.useFakeTimers();
    try {
      const { hub, gateway, watches } = setup();
      const asked: string[] = [];
      watches.define('step', {
        first: () => Promise.resolve({ part: { view: {} }, state: 0 }),
        next: (query) => {
          asked.push(JSON.stringify(query));
          return Promise.resolve(null);
        },
      });
      const queries = [
        { key: 'run-1', step: 'implement' },
        { key: 'run-1', step: 'commit' },
        { key: 'run-1', step: 'plan' },
        { key: 'run-1', step: 'checks' },
        { key: 'run-2', step: 'implement' },
      ];
      queries.forEach((_query, index) => {
        watches.connect({ id: `socket-${index}`, login: null, emit: () => undefined });
      });
      await Promise.all(queries.map((query, index) => watches.watch(`socket-${index}`, 'step', query)));
      hub.appended({
        key: 'run-1',
        events: [
          stored(1, 'implement', 'attempt-1', 'command.started'),
          stored(2, 'commit', 'attempt-1', 'agent.message'),
          stored(3, 'plan', 'attempt-1', 'attempt.started'),
          stored(4, 'checks', 'attempt-1', 'command.finished'),
        ],
      });
      await jest.advanceTimersByTimeAsync(500);
      expect(asked).toEqual([queries[0], queries[2], queries[3]].map((query) => JSON.stringify(query)));
      await gateway.onModuleDestroy();
    } finally {
      jest.useRealTimers();
    }
  });
});
