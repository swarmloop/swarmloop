import type { OverviewRange, OverviewView, RunsView } from '../../contract/api';
import { LivePush, type OverviewSocket } from './live-push';
import type { OverviewService } from './overview.service';

const VIEW = { runs: [] } as unknown as RunsView;

/** A service that answers each query with the money it was told, and records the queries it answered. */
function serviceOf() {
  const answered: string[] = [];
  const usd = { day: 1, week: 2, '30d': 3, all: 4 } as Record<OverviewRange, number>;
  const service = {
    answer: async (_view: RunsView, range: OverviewRange, tz: number) => {
      answered.push(`${range}|${tz}`);
      return { range, money: { code: usd[range] } } as unknown as OverviewView;
    },
  } as unknown as OverviewService;
  return { service, answered, usd };
}

function socketOf(id: string) {
  const sent: OverviewView[] = [];
  const socket: OverviewSocket = { id, emit: (_event, view) => sent.push(view) };
  return { socket, sent };
}

describe('LivePush', () => {
  it('sends a socket its answer at once', async () => {
    const { service } = serviceOf();
    const { socket, sent } = socketOf('a');

    await new LivePush(service).watch(socket, { range: 'week', tz: 0 }, VIEW);

    expect(sent).toMatchObject([{ range: 'week' }]);
  });

  it('answers a query shared by two sockets once, and sends each socket only an answer that changed', async () => {
    const { service, answered, usd } = serviceOf();
    const push = new LivePush(service);
    const first = socketOf('a');
    const second = socketOf('b');
    await push.watch(first.socket, { range: 'week', tz: -60 }, VIEW);
    await push.watch(second.socket, { range: 'week', tz: -60 }, VIEW);
    answered.length = 0;

    await push.refresh(VIEW);
    expect(answered).toEqual(['week|-60']);
    expect([first.sent.length, second.sent.length]).toEqual([1, 1]);

    usd.week = 9;
    await push.refresh(VIEW);
    expect(first.sent).toMatchObject([{ money: { code: 2 } }, { money: { code: 9 } }]);
    expect(second.sent).toHaveLength(2);
  });

  it('answers a socket with another range or time zone by its own query', async () => {
    const { service, answered, usd } = serviceOf();
    const push = new LivePush(service);
    const week = socketOf('a');
    const day = socketOf('b');
    await push.watch(week.socket, { range: 'week', tz: 0 }, VIEW);
    await push.watch(day.socket, { range: 'day', tz: 120 }, VIEW);
    answered.length = 0;

    usd.day = 7;
    await push.refresh(VIEW);

    expect(answered.sort()).toEqual(['day|120', 'week|0']);
    expect(week.sent).toHaveLength(1);
    expect(day.sent).toMatchObject([{ money: { code: 1 } }, { money: { code: 7 } }]);
  });

  it('replaces the query of a socket that asks again', async () => {
    const { service, answered } = serviceOf();
    const push = new LivePush(service);
    const { socket, sent } = socketOf('a');
    await push.watch(socket, { range: 'week', tz: 0 }, VIEW);
    await push.watch(socket, { range: 'all', tz: 0 }, VIEW);
    answered.length = 0;

    await push.refresh(VIEW);

    expect(answered).toEqual(['all|0']);
    expect(sent.map(({ range }) => range)).toEqual(['week', 'all']);
  });

  it('forgets a socket on disconnect: it is no longer answered and gets nothing', async () => {
    const { service, answered, usd } = serviceOf();
    const push = new LivePush(service);
    const { socket, sent } = socketOf('a');
    await push.watch(socket, { range: 'week', tz: 0 }, VIEW);
    answered.length = 0;

    push.forget('a');
    usd.week = 9;
    await push.refresh(VIEW);

    expect(answered).toEqual([]);
    expect(sent).toHaveLength(1);
  });

  it('sends nothing to a socket that left while its first answer was worked out', async () => {
    const { service } = serviceOf();
    const push = new LivePush(service);
    const { socket, sent } = socketOf('a');

    const watching = push.watch(socket, { range: 'week', tz: 0 }, VIEW);
    push.forget('a');
    await watching;

    expect(sent).toEqual([]);
  });
});
