import { act, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OverviewTime } from '@contract/api';
import { overviewScopes } from '../../../test/fixtures/overview-scopes';
import { weekdayTime } from '../../../lib/format/format';
import { MoneyTiles } from './money-tiles';
import { SentBack } from './sent-back';
import { TimeBlock } from './time-block';

const [inshop] = overviewScopes();
const HOUR = 3_600_000;
const [done, open, queued] = inshop.milestones.map((pick) => pick.block);

const MINUTE = 60_000;

describe('TimeBlock', () => {
  beforeEach(() => {
    // The open fixture milestone started 5 days before this instant and ends in 5 days; the picture's started 24 h 07 min before it.
    vi.useFakeTimers({ now: Date.parse('2026-01-07T08:00:00.000Z'), toFake: ['Date', 'setInterval', 'clearInterval'] });
  });
  afterEach(() => vi.useRealTimers());

  it('shows an open milestone: elapsed, left, the bar and the end', () => {
    const { container } = render(<TimeBlock time={open.time} paused={false} />);
    expect(screen.getByRole('heading', { name: 'Time' })).toBeInTheDocument();
    expect(screen.getByText('120 h 00 min')).toBeInTheDocument();
    expect(container).toHaveTextContent('running · about 120 h left');
    expect(screen.getByText(`started ${weekdayTime(open.time.startedAt ?? '')}`)).toBeInTheDocument();
    expect(screen.getByText('50% of the time')).toBeInTheDocument();
    expect(screen.getByText(`done about ${weekdayTime(open.time.endAt ?? '')}`)).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Time: 50% of the time used, the rest left' })).toBeInTheDocument();
  });

  it('says paused in a paused backlog, keeps the time left as sent while the elapsed time counts on, and names no end', () => {
    const { container } = render(<TimeBlock time={open.time} paused />);
    expect(container).toHaveTextContent('paused · about 120 h left');
    expect(screen.queryByText(/^done about /)).not.toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(12 * HOUR);
    });

    expect(screen.getByText('132 h 00 min')).toBeInTheDocument();
    expect(container).toHaveTextContent('paused · about 120 h left');
  });

  it('counts elapsed, time left and the percent on with the page clock, from the sent times', () => {
    const { container } = render(<TimeBlock time={open.time} paused={false} />);
    expect(screen.getByText('120 h 00 min')).toBeInTheDocument();
    expect(container).toHaveTextContent('running · about 120 h left');
    expect(screen.getByText('50% of the time')).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(10 * MINUTE);
    });

    expect(screen.getByText('120 h 10 min')).toBeInTheDocument();
    expect(container).toHaveTextContent('running · about 119 h left');
    expect(screen.getByText('50% of the time')).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(12 * HOUR);
    });

    expect(screen.getByText('132 h 10 min')).toBeInTheDocument();
    expect(screen.getByText('55% of the time')).toBeInTheDocument();
  });

  it('stops counting a finished milestone: its elapsed time is its start to its end', () => {
    render(<TimeBlock time={done.time} paused={false} />);
    act(() => {
      vi.advanceTimersByTime(10 * MINUTE);
    });
    expect(screen.getByText('504 h 00 min')).toBeInTheDocument();
    expect(screen.getByText('100% of the time')).toBeInTheDocument();
  });

  it('writes the picture words for a time started on a Monday evening', () => {
    const startedAt = new Date(2026, 11, 14, 20, 3).toISOString();
    vi.setSystemTime(Date.parse(startedAt) + 24 * HOUR + 7 * 60_000);
    const time: OverviewTime = {
      startedAt,
      endAt: new Date(2026, 11, 16, 6, 15).toISOString(),
      finished: false,
      elapsedMs: 24 * HOUR + 7 * 60_000,
      leftMs: 10 * HOUR + 5 * 60_000,
      percentOfTime: 70,
      noEstimate: null,
    };
    const { container } = render(<TimeBlock time={time} paused={false} />);
    expect(screen.getByText('24 h 07 min')).toBeInTheDocument();
    expect(container).toHaveTextContent('running · about 10 h left');
    expect(screen.getByText('started Mon 20:03')).toBeInTheDocument();
    expect(screen.getByText('71% of the time')).toBeInTheDocument();
    expect(screen.getByText('done about Wed 06:15')).toBeInTheDocument();
  });

  it('shows a finished milestone as done, with its final end', () => {
    render(<TimeBlock time={done.time} paused={false} />);
    expect(screen.getByText('done')).toBeInTheDocument();
    expect(screen.getByText('100% of the time')).toBeInTheDocument();
    expect(screen.getByText(`done ${weekdayTime(done.time.endAt ?? '')}`)).toBeInTheDocument();
  });

  it('says why there is no estimate instead of the end and the left time', () => {
    const time: OverviewTime = {
      ...open.time,
      endAt: null,
      leftMs: null,
      percentOfTime: null,
      noEstimate: 'no estimate while a task waits for you',
    };
    render(<TimeBlock time={time} paused={false} />);
    expect(screen.getByText('running · no estimate while a task waits for you')).toBeInTheDocument();
    expect(screen.queryByText(/done about/)).not.toBeInTheDocument();
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
  });

  it('says the server estimate takes longer than usual, with no left time and no end', () => {
    const time: OverviewTime = {
      ...open.time,
      endAt: null,
      leftMs: null,
      percentOfTime: null,
      noEstimate: 'takes longer than usual',
    };
    const { container } = render(<TimeBlock time={time} paused={false} />);
    expect(screen.getByText('running · takes longer than usual')).toBeInTheDocument();
    expect(container).not.toHaveTextContent('left');
    expect(screen.queryByText(/done about/)).not.toBeInTheDocument();
  });

  it('only formats a left time of under a minute, with no minimum of its own', () => {
    const { container } = render(
      <TimeBlock time={{ ...open.time, endAt: new Date(Date.now() + 30_000).toISOString() }} paused={false} />,
    );
    expect(container).toHaveTextContent('running · about under 1 min left');
  });

  it('says a milestone has not started and draws no bar', () => {
    render(<TimeBlock time={queued.time} paused={false} />);
    expect(screen.getByText('Not started yet')).toBeInTheDocument();
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
  });
});

describe('MoneyTiles', () => {
  it('shows three named tiles with dollars, time and the sentences of the picture', () => {
    render(<MoneyTiles money={open.money} />);
    expect(screen.queryByRole('heading', { name: 'Money' })).not.toBeInTheDocument();
    const tiles = screen.getAllByRole('listitem');
    expect(tiles).toHaveLength(3);
    expect(within(tiles[0]).getByText('Total')).toBeInTheDocument();
    expect(within(tiles[0]).getByText('$84.20')).toBeInTheDocument();
    expect(within(tiles[0]).getByText('in 120 h 00 min')).toBeInTheDocument();
    expect(tiles[0]).toHaveTextContent('tasks $77.70 · planners $6.50');
    expect(within(tiles[1]).getByText('An epic, with its subtasks')).toBeInTheDocument();
    expect(within(tiles[1]).getByText('$17.50')).toBeInTheDocument();
    expect(within(tiles[1]).getByText('6 h 00 min')).toBeInTheDocument();
    expect(
      within(tiles[1]).getByText('3 finished epics of about 5 subtasks each, their own planning and review included'),
    ).toBeInTheDocument();
    expect(within(tiles[2]).getByText('A subtask')).toBeInTheDocument();
    expect(within(tiles[2]).getByText('$2.90')).toBeInTheDocument();
    expect(within(tiles[2]).getByText('40 min on average')).toBeInTheDocument();
    expect(within(tiles[2]).getByText('12 finished subtasks, each from plan to merge')).toBeInTheDocument();
  });

  it('says one finished epic and one finished subtask in the singular', () => {
    const money = {
      ...open.money,
      epic: { usd: 30, ms: 3 * HOUR, finished: 1, subtasks: 7 },
      subtask: { usd: 2.19, ms: HOUR, finished: 1 },
    };
    render(<MoneyTiles money={money} />);
    expect(screen.getByText('1 finished epic of 7 subtasks, its own planning and review included')).toBeInTheDocument();
    expect(screen.getByText('1 finished subtask, from plan to merge')).toBeInTheDocument();
  });

  it('says one subtask in the singular for one finished epic and for several', () => {
    const { rerender } = render(
      <MoneyTiles money={{ ...open.money, epic: { usd: 30, ms: 3 * HOUR, finished: 1, subtasks: 1 } }} />,
    );
    expect(screen.getByText('1 finished epic of 1 subtask, its own planning and review included')).toBeInTheDocument();
    rerender(<MoneyTiles money={{ ...open.money, epic: { usd: 30, ms: 3 * HOUR, finished: 3, subtasks: 1 } }} />);
    expect(
      screen.getByText('3 finished epics of about 1 subtask each, their own planning and review included'),
    ).toBeInTheDocument();
  });

  it('says what is missing for a null epic and subtask tile', () => {
    render(<MoneyTiles money={queued.money} />);
    expect(screen.getByText('No finished epics yet')).toBeInTheDocument();
    expect(screen.getByText('No finished subtasks yet')).toBeInTheDocument();
    expect(screen.getByText('no time yet')).toBeInTheDocument();
  });
});

describe('SentBack', () => {
  it('shows the count, one bar split by source and the three sources with counts', () => {
    render(<SentBack sentBack={open.sentBack} />);
    expect(screen.getByRole('heading', { name: 'Sent back before main' })).toBeInTheDocument();
    expect(screen.getByText('26')).toBeInTheDocument();
    expect(screen.getAllByTestId('segment').map((s) => s.dataset.key)).toEqual(['review', 'checks', 'pipeline']);
    expect(screen.getByRole('img', { name: 'Sent back: code review 14, checks 9, pipeline 3' })).toBeInTheDocument();
    const sources = screen.getAllByRole('listitem').map((item) => item.textContent);
    expect(sources).toEqual(['14 code review', '9 checks', '3 pipeline']);
  });

  it('says nothing was sent back for a total of 0', () => {
    render(<SentBack sentBack={queued.sentBack} />);
    expect(screen.getByText('Nothing was sent back')).toBeInTheDocument();
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
  });
});
