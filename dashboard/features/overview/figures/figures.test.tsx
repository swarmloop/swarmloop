import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { OverviewTime } from '@contract/api';
import { overviewScopes } from '../../../test/fixtures/overview-scopes';
import { when } from '../../../lib/format/format';
import { MoneyTiles } from './money-tiles';
import { SentBack } from './sent-back';
import { TimeBlock } from './time-block';

const [inshop] = overviewScopes();
const [done, open, queued] = inshop.milestones.map((pick) => pick.block);

describe('TimeBlock', () => {
  it('shows an open milestone: elapsed, left, the bar and the end', () => {
    render(<TimeBlock time={open.time} />);
    expect(screen.getByRole('heading', { name: 'Time' })).toBeInTheDocument();
    expect(screen.getByText('120h 0m')).toBeInTheDocument();
    expect(screen.getByText('running · about 120h 0m left')).toBeInTheDocument();
    expect(screen.getByText(`started ${when(open.time.startedAt ?? '')}`)).toBeInTheDocument();
    expect(screen.getByText('50% of the time')).toBeInTheDocument();
    expect(screen.getByText(`done about ${when(open.time.endAt ?? '')}`)).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Time: 50% of the time used, the rest left' })).toBeInTheDocument();
  });

  it('shows a finished milestone as done, with its final end', () => {
    render(<TimeBlock time={done.time} />);
    expect(screen.getByText('done')).toBeInTheDocument();
    expect(screen.getByText('100% of the time')).toBeInTheDocument();
    expect(screen.getByText(`done ${when(done.time.endAt ?? '')}`)).toBeInTheDocument();
  });

  it('says why there is no estimate instead of the end and the left time', () => {
    const time: OverviewTime = {
      ...open.time,
      endAt: null,
      leftMs: null,
      percentOfTime: null,
      noEstimate: 'no estimate while a task waits for you',
    };
    render(<TimeBlock time={time} />);
    expect(screen.getByText('running · no estimate while a task waits for you')).toBeInTheDocument();
    expect(screen.queryByText(/done about/)).not.toBeInTheDocument();
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
  });

  it('says a milestone has not started and draws no bar', () => {
    render(<TimeBlock time={queued.time} />);
    expect(screen.getByText('Not started yet')).toBeInTheDocument();
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
  });
});

describe('MoneyTiles', () => {
  it('shows three tiles with price, time and what they average', () => {
    render(<MoneyTiles money={open.money} />);
    const tiles = screen.getAllByRole('listitem');
    expect(tiles).toHaveLength(3);
    expect(within(tiles[0]).getByText('$84.20')).toBeInTheDocument();
    expect(within(tiles[0]).getByText('120h 0m')).toBeInTheDocument();
    expect(within(tiles[0]).getByText('$77.70 for tasks and $6.50 for planners')).toBeInTheDocument();
    expect(within(tiles[1]).getByText('$17.50')).toBeInTheDocument();
    expect(within(tiles[1]).getByText('6h 0m')).toBeInTheDocument();
    expect(
      within(tiles[1]).getByText('Average of 3 finished epics, about 5 subtasks each, their own steps included'),
    ).toBeInTheDocument();
    expect(within(tiles[2]).getByText('$2.90')).toBeInTheDocument();
    expect(within(tiles[2]).getByText('40m 0s')).toBeInTheDocument();
    expect(within(tiles[2]).getByText('Average of 12 finished subtasks')).toBeInTheDocument();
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
    const sources = screen.getAllByRole('listitem').map((item) => item.textContent);
    expect(sources).toEqual(['code review14', 'checks9', 'pipeline3']);
  });

  it('says nothing was sent back for a total of 0', () => {
    render(<SentBack sentBack={queued.sentBack} />);
    expect(screen.getByText('Nothing was sent back')).toBeInTheDocument();
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
  });
});
