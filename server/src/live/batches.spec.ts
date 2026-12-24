import { Logger } from '@nestjs/common';
import { LiveFlowRooms } from '../api/live-flow-rooms';
import { LivePublisher } from '../api/live-publisher';
import {
  factsOf,
  noBacklogLive,
  noDone,
  noFacts,
  noPush,
  noStats,
  noUsage,
  pushOf,
  rowsOf,
  runChanged,
  runsOf,
  serverOf,
  backlogWritten,
} from '../api/live.gateway.spec-helpers';
import type { LivePush } from '../api/overview/live-push';
import type { RunListRows } from '../api/run-queries/run-list/rows';
import type { StatsPush } from '../api/stats/push';
import { FakeClock } from '../core/fake-clock.spec-helpers';
import { backgroundWork } from '../core/runtime/background-work';
import { LiveBatches, type LiveBatch } from './batches';
import { LiveWatches } from './watch-registry';

/** The publishes a test left running; each spec ends them, so the next one finds no work behind it. */
const running: Array<() => void> = [];

/** A publish that records each batch and ends only when the test says so. */
function heldPublish() {
  const published: LiveBatch[] = [];
  const ends: Array<() => void> = [];
  const publish = (batch: LiveBatch): Promise<void> => {
    published.push(batch);
    return new Promise<void>((resolve) => {
      ends.push(resolve);
      running.push(resolve);
    });
  };
  return { published, ends, publish };
}

describe('LiveBatches', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(async () => {
    running.splice(0).forEach((end) => end());
    await backgroundWork.settled();
    jest.useRealTimers();
  });

  it('publishes the changes, spends and backlog changes of one 100 ms window as one batch', async () => {
    const { published, ends, publish } = heldPublish();
    const batches = new LiveBatches(publish, backgroundWork.owner('batches-spec'));
    batches.add(runChanged('run-1'));
    await jest.advanceTimersByTimeAsync(60);
    batches.addSpend('run-2');
    batches.addBacklog(backlogWritten());
    expect(published).toEqual([]);
    await jest.advanceTimersByTimeAsync(40);
    expect(published).toEqual([
      { changes: [runChanged('run-1')], spent: ['run-2'], backlogChanges: [backlogWritten()] },
    ]);
    ends[0]();
    await jest.advanceTimersByTimeAsync(1000);
    expect(published).toHaveLength(1);
  });

  it('holds a change that comes during a publish until that publish ends, and publishes it alone as the next batch', async () => {
    const { published, ends, publish } = heldPublish();
    const batches = new LiveBatches(publish, backgroundWork.owner('batches-spec'));
    batches.add(runChanged('run-1'));
    await jest.advanceTimersByTimeAsync(100);
    batches.add(runChanged('run-2'));
    batches.addSpend('run-3');
    await jest.advanceTimersByTimeAsync(5000);
    expect(published).toHaveLength(1);

    ends[0]();
    await jest.advanceTimersByTimeAsync(0);
    expect(published).toEqual([
      { changes: [runChanged('run-1')], spent: [], backlogChanges: [] },
      { changes: [runChanged('run-2')], spent: ['run-3'], backlogChanges: [] },
    ]);
  });

  it('starts the next batch at the end of its own window when the publish before it ended sooner', async () => {
    const { published, ends, publish } = heldPublish();
    const batches = new LiveBatches(publish, backgroundWork.owner('batches-spec'));
    batches.add(runChanged('run-1'));
    await jest.advanceTimersByTimeAsync(100);
    batches.add(runChanged('run-2'));
    ends[0]();
    await jest.advanceTimersByTimeAsync(99);
    expect(published).toHaveLength(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(published.map((batch) => batch.changes)).toEqual([[runChanged('run-1')], [runChanged('run-2')]]);
  });

  it('publishes the changes that came behind a running publish once, with no empty batch after them', async () => {
    const { published, ends, publish } = heldPublish();
    const batches = new LiveBatches(publish, backgroundWork.owner('batches-spec'));
    batches.add(runChanged('run-1'));
    await jest.advanceTimersByTimeAsync(100);
    batches.add(runChanged('run-2'));
    await jest.advanceTimersByTimeAsync(100);
    batches.add(runChanged('run-3'));
    ends[0]();
    await jest.advanceTimersByTimeAsync(0);
    expect(published.map((batch) => batch.changes)).toEqual([
      [runChanged('run-1')],
      [runChanged('run-2'), runChanged('run-3')],
    ]);
    ends[1]();
    await jest.advanceTimersByTimeAsync(1000);
    expect(published).toHaveLength(2);
  });

  it('starts the next batch after a publish that failed', async () => {
    const published: LiveBatch[] = [];
    const work = backgroundWork.owner('batches-spec');
    const batches = new LiveBatches((batch) => {
      published.push(batch);
      return published.length === 1 ? Promise.reject(new Error('down')) : Promise.resolve();
    }, work);
    batches.add(runChanged('run-1'));
    await jest.advanceTimersByTimeAsync(100);
    batches.add(runChanged('run-2'));
    await jest.advanceTimersByTimeAsync(100);
    expect(published).toHaveLength(2);
    await backgroundWork.settled();
  });

  it('drops what is collected when it is closed, and what waits behind a running publish', async () => {
    const { published, ends, publish } = heldPublish();
    const batches = new LiveBatches(publish, backgroundWork.owner('batches-spec'));
    batches.add(runChanged('run-1'));
    batches.close();
    await jest.advanceTimersByTimeAsync(1000);
    expect(published).toEqual([]);

    batches.add(runChanged('run-2'));
    await jest.advanceTimersByTimeAsync(100);
    batches.add(runChanged('run-3'));
    await jest.advanceTimersByTimeAsync(100);
    batches.close();
    ends[0]();
    await jest.advanceTimersByTimeAsync(1000);
    expect(published).toHaveLength(1);
  });

  it('ends the Stats refresh of a batch inside that batch, before the next one starts', async () => {
    const refreshes: Array<() => void> = [];
    const stats = {
      refresh: jest.fn(() => new Promise<void>((resolve) => refreshes.push(resolve))),
    } as unknown as StatsPush;
    const server = serverOf(1, []);
    const publisher = new LivePublisher(
      rowsOf([{ key: 'run-1' }, { key: 'run-2' }]) as unknown as RunListRows,
      new FakeClock(),
      noUsage(),
      noDone(),
      noPush(),
      stats,
      new LiveFlowRooms(runsOf().service, () => server),
      noBacklogLive(),
      new LiveWatches(),
      noFacts(),
      () => server,
    );
    const published: string[] = [];
    const work = backgroundWork.owner('batches-spec');
    const batches = new LiveBatches((batch) => {
      published.push(batch.changes.map((change) => change.key).join(','));
      return publisher.publish(batch);
    }, work);
    batches.add(runChanged('run-1'));
    await jest.advanceTimersByTimeAsync(100);
    batches.add(runChanged('run-2'));
    await jest.advanceTimersByTimeAsync(5000);
    expect(published).toEqual(['run-1']);
    expect(refreshes).toHaveLength(1);

    refreshes[0]();
    await jest.advanceTimersByTimeAsync(0);
    expect(published).toEqual(['run-1', 'run-2']);
    refreshes[1]();
    await backgroundWork.settled();
  });

  describe('the held backlog facts of a batch', () => {
    /**
     * A publisher whose facts, watches and Overview push each add their name to `order` when a batch reaches them.
     * `watching` says what answers from the facts: the Overview, the `figures` watch, or nothing.
     */
    function publisherOf(
      order: string[],
      options: { onApply?: () => void; watching?: 'overview' | 'figures' | 'nothing'; rowsFail?: boolean } = {},
    ) {
      const { onApply = () => order.push('facts'), watching = 'overview', rowsFail = false } = options;
      const server = serverOf(1, []);
      const { facts, applied } = factsOf([{ kind: 'items', ids: [] }], onApply);
      const watches = {
        onBatch: async () => void order.push('watches'),
        watching: (name: string) => watching === 'figures' && name === 'figures',
      } as unknown as LiveWatches;
      const base = pushOf();
      const rows = rowsOf([{ key: 'run-1' }]);
      if (rowsFail) rows.update.mockRejectedValue(new Error('pool timeout'));
      const push = {
        ...base.push,
        watched: () => watching === 'overview',
        refresh: async (...args: Parameters<LivePush['refresh']>) => {
          order.push('overview');
          await base.push.refresh(...args);
        },
      } as LivePush;
      const publisher = new LivePublisher(
        rows as unknown as RunListRows,
        new FakeClock(),
        noUsage(),
        noDone(),
        push,
        noStats(),
        new LiveFlowRooms(runsOf().service, () => server),
        noBacklogLive(),
        watches,
        facts,
        () => server,
      );
      publisher.setBaseline({ runs: [] });
      publisher.setDoneBaseline([], []);
      return { publisher, applied };
    }

    it('lays one batch over the facts once, with the readiness change, before the watches and the Overview', async () => {
      const order: string[] = [];
      const { publisher, applied } = publisherOf(order);
      const change = runChanged('run-1');
      const backlogChange = backlogWritten();

      await publisher.publish({ changes: [change], spent: [], backlogChanges: [backlogChange] });

      expect(order).toEqual(['facts', 'watches', 'overview']);
      expect(applied).toEqual([{ changes: [change, { kind: 'items', ids: [] }], backlogChanges: [backlogChange] }]);
    });

    it('lays no spend over the facts', async () => {
      const order: string[] = [];
      const { publisher, applied } = publisherOf(order);

      await publisher.publish({ changes: [], spent: ['run-1'], backlogChanges: [] });

      expect(applied).toEqual([]);
      expect(order).toEqual(['watches']);
    });

    it('logs a batch the facts could not take, and still gives it to the watches and the Overview', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      try {
        const order: string[] = [];
        const { publisher } = publisherOf(order, {
          onApply: () => {
            throw new Error('database busy');
          },
        });

        await publisher.publish({ changes: [runChanged('run-1')], spent: [], backlogChanges: [] });

        expect(warn).toHaveBeenCalledWith(expect.stringContaining('run-1'));
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('database busy'));
        expect(order).toEqual(['watches', 'overview']);
      } finally {
        warn.mockRestore();
      }
    });

    it('lays the batch over the facts when the figures watch alone answers from them', async () => {
      const order: string[] = [];
      const { publisher, applied } = publisherOf(order, { watching: 'figures' });

      await publisher.publish({ changes: [runChanged('run-1')], spent: [], backlogChanges: [] });

      expect(applied).toHaveLength(1);
    });

    it('leaves the facts alone while nothing answers from them, and still gives the batch to the watches', async () => {
      const order: string[] = [];
      const { publisher, applied } = publisherOf(order, { watching: 'nothing' });

      await publisher.publish({ changes: [runChanged('run-1')], spent: [], backlogChanges: [] });

      expect(applied).toEqual([]);
      expect(order).toEqual(['watches', 'overview']);
    });

    it('lays a batch over the facts even when the run rows of that batch cannot be read', async () => {
      const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      try {
        const order: string[] = [];
        const { publisher, applied } = publisherOf(order, { rowsFail: true });
        const change = runChanged('run-1');

        await publisher.publish({ changes: [change], spent: [], backlogChanges: [] });

        expect(error).toHaveBeenCalledWith('pool timeout');
        expect(applied).toEqual([{ changes: [change, { kind: 'items', ids: [] }], backlogChanges: [] }]);
      } finally {
        error.mockRestore();
      }
    });
  });
});
