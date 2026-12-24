import 'reflect-metadata';
import type { RunListRows } from './run-queries/run-list/rows';
import { FakeClock } from '../core/fake-clock.spec-helpers';
import { LiveGateway } from './live.gateway';
import type { AuthService } from '../auth/sessions/auth.service';
import { LiveHub } from '../live/live.hub';
import { emptyChange } from '../live/change';
import { ContainerGate } from '../sandbox/containers/container-gate';
import {
  backlogWritten,
  clientOf,
  doneOf,
  noPush,
  noBacklogLive,
  noFacts,
  noWatches,
  noStats,
  noUsage,
  rowsOf,
  runChanged,
  runsOf,
  serverOf,
} from './live.gateway.spec-helpers';
import type { DoneLatelyItem } from '../contract/views/overview/done';

const auth = {} as AuthService;

describe('LiveGateway Done lately', () => {
  const item = (key: string, milestone = false) =>
    ({ key, title: key, milestone, runKeys: [key], usd: 0 }) as unknown as DoneLatelyItem;

  type Row = Parameters<typeof rowsOf>[0][number];

  /**
   * A gateway over the run rows (one working run unless the spec gives rows; a spec changes a row after the connect),
   * the items the spec sets, and the `done` events sent to every socket.
   */
  function gatewayOf(first: DoneLatelyItem[], runs: Row[] = [{ key: 'run-1' }]) {
    const hub = new LiveHub();
    const done = doneOf(first);
    const gateway = new LiveGateway(
      hub,
      runsOf().service,
      auth,
      new ContainerGate(),
      rowsOf(runs) as unknown as RunListRows,
      new FakeClock(),
      noUsage(),
      done.service,
      noPush(),
      noStats(),
      noBacklogLive(),
      noWatches(),
      noFacts(),
    );
    const server = serverOf(1, []);
    gateway.server = server;
    gateway.onModuleInit();
    const emit = (server as unknown as { emit: jest.Mock }).emit;
    const sent = () => emit.mock.calls.filter(([name]) => name === 'done').map(([, items]) => items);
    const connect = async () => {
      const told: Array<[string, unknown]> = [];
      await gateway.handleConnection(clientOf(told));
      return told;
    };
    return { hub, done, gateway, sent, connect };
  }

  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('gives a new socket the pause state and the items, and no run list', async () => {
    const { connect, gateway } = gatewayOf([item('run-1')]);
    const told = await connect();
    expect(told.map(([name]) => name)).toEqual(['server', 'done']);
    expect(told[1][1]).toEqual({ items: [item('run-1')] });
    gateway.onModuleDestroy();
  });

  it('gives a socket that connects later the whole list, whatever an earlier socket was sent', async () => {
    const { connect, hub, done, gateway } = gatewayOf([item('run-1')], [{ key: 'run-1', state: 'done' }]);
    await connect();
    done.held.items = [item('run-2'), item('run-1')];
    hub.changed(runChanged('run-1'));
    await jest.advanceTimersByTimeAsync(100);
    const told = await connect();
    expect(told.find(([name]) => name === 'done')?.[1]).toEqual({ items: [item('run-2'), item('run-1')] });
    gateway.onModuleDestroy();
  });

  it("makes no Done lately read for a batch with only working runs' changes", async () => {
    const { connect, hub, done, gateway, sent } = gatewayOf([item('run-1')]);
    await connect();
    (done.service.fromView as jest.Mock).mockClear();
    done.held.items = [item('run-2')];
    hub.changed(runChanged('run-1'));
    await jest.advanceTimersByTimeAsync(100);
    expect(sent()).toEqual([]);
    expect((done.service.fromView as jest.Mock).mock.calls).toEqual([]);
    gateway.onModuleDestroy();
  });

  it('sends one done event with a run that finishes first', async () => {
    const runs: Row[] = [{ key: 'run-1', state: 'done' }, { key: 'run-2' }];
    const { connect, hub, done, gateway, sent } = gatewayOf([item('run-1')], runs);
    await connect();
    (done.service.fromView as jest.Mock).mockClear();
    runs[1].state = 'done';
    done.held.items = [item('run-2'), item('run-1')];
    hub.changed(runChanged('run-2'));
    hub.changed(runChanged('run-1'));
    await jest.advanceTimersByTimeAsync(100);
    expect((done.service.fromView as jest.Mock).mock.calls).toHaveLength(1);
    expect(sent()).toEqual([{ changed: [item('run-2')], removed: [], order: ['run-2', 'run-1'] }]);
    gateway.onModuleDestroy();
  });

  it('sends no done event when a change to a done run leaves the items equal', async () => {
    const { connect, hub, done, gateway, sent } = gatewayOf([item('run-1')], [{ key: 'run-1', state: 'done' }]);
    await connect();
    (done.service.fromView as jest.Mock).mockClear();
    hub.changed(runChanged('run-1'));
    await jest.advanceTimersByTimeAsync(100);
    expect((done.service.fromView as jest.Mock).mock.calls).toHaveLength(1);
    expect(sent()).toEqual([]);
    gateway.onModuleDestroy();
  });

  const milestoneChange = (backlog = 'main', ...numbers: number[]) => ({
    ...emptyChange(backlog),
    milestones: numbers,
  });

  it('sends one done part with the milestone when a backlog write accepts it', async () => {
    const { connect, hub, done, gateway, sent } = gatewayOf([item('run-1')]);
    await connect();
    done.held.items = [item('main/1', true), item('run-1')];
    done.held.accepted.add(1);
    hub.backlogChanged(milestoneChange('main', 1));
    await jest.advanceTimersByTimeAsync(100);
    expect(sent()).toEqual([{ changed: [item('main/1', true)], removed: [], order: ['main/1', 'run-1'] }]);
    gateway.onModuleDestroy();
  });

  it('sends the milestone out again when a write stops it being accepted', async () => {
    const { connect, hub, done, gateway, sent } = gatewayOf([item('main/1', true)]);
    done.held.accepted.add(1);
    await connect();
    done.held.items = [];
    done.held.accepted.delete(1);
    hub.backlogChanged(milestoneChange('main', 1));
    await jest.advanceTimersByTimeAsync(100);
    expect(sent()).toEqual([{ changed: [], removed: ['main/1'], order: [] }]);
    gateway.onModuleDestroy();
  });

  it("works nothing out for a milestone's cost or a task move, which leave its acceptance as it was", async () => {
    const { connect, hub, done, gateway, sent } = gatewayOf([item('run-1')]);
    await connect();
    (done.service.fromView as jest.Mock).mockClear();
    done.held.items = [item('run-2')];
    hub.backlogChanged(milestoneChange('main', 1));
    hub.backlogChanged({ ...emptyChange('main'), tasks: ['task'] });
    await jest.advanceTimersByTimeAsync(100);
    expect(sent()).toEqual([]);
    expect((done.service.fromView as jest.Mock).mock.calls).toEqual([]);
    expect((done.service.acceptedAmong as jest.Mock).mock.calls).toEqual([['main', [1]]]);
    gateway.onModuleDestroy();
  });

  it('works nothing out for a backlog event', async () => {
    const { connect, hub, done, gateway, sent } = gatewayOf([]);
    await connect();
    done.held.items = [item('web/1', true)];
    hub.backlog({} as never);
    await jest.advanceTimersByTimeAsync(100);
    expect(sent()).toEqual([]);
    expect((done.service.fromView as jest.Mock).mock.calls).toEqual([]);
    gateway.onModuleDestroy();
  });

  it('works nothing out and reads no rows for a batch of spent keys alone', async () => {
    const { connect, hub, done, gateway, sent } = gatewayOf([item('run-1')]);
    await connect();
    (done.service.fromView as jest.Mock).mockClear();
    done.held.items = [item('run-2')];
    hub.log({ key: 'run-1', step: 'implement', body: '', usage: { tokensIn: 1, tokensOut: 0, usd: 0 } });
    await jest.advanceTimersByTimeAsync(100);
    expect(sent()).toEqual([]);
    expect((done.service.fromView as jest.Mock).mock.calls).toEqual([]);
    gateway.onModuleDestroy();
  });

  it('works nothing out before a first connect', async () => {
    const { hub, done, gateway, sent } = gatewayOf([item('run-1')]);
    hub.changed(runChanged('run-1'));
    hub.backlogChanged(backlogWritten());
    await jest.advanceTimersByTimeAsync(100);
    expect(sent()).toEqual([]);
    expect((done.service.fromView as jest.Mock).mock.calls).toEqual([]);
    gateway.onModuleDestroy();
  });
});
