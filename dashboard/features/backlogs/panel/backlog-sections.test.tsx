import { act, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getBacklogDecisions } from '../../../lib/endpoints/backlog-endpoints';
import { QueryWrapper } from '../../../test/render/query-wrapper';
import { receive } from '../../../test/environment/fake-socket';
import { LiveBridgeProvider } from '../../shell';
import { backlogView, itemsPart, milestone, requirement } from '../../../test/fixtures/backlog-fixtures';
import { BacklogSections } from './backlog-sections';

vi.mock('../../../lib/live', async () => (await import('../../../test/environment/fake-socket')).fakeLive());
vi.mock('../../../lib/endpoints/backlog-endpoints', () => ({ getBacklogDecisions: vi.fn() }));

function Wrapper({ children }: { children: ReactNode }) {
  return (
    <QueryWrapper>
      <LiveBridgeProvider>{children}</LiveBridgeProvider>
    </QueryWrapper>
  );
}

const view = backlogView({
  milestones: [milestone(), milestone({ number: 4, title: 'Shipping', status: 'proposed' })],
  requirements: [
    requirement({ ref: 'M4.R1', milestone: 4, text: 'Label printed', status: 'open' }),
    requirement({ ref: 'M3.R1', text: 'A shopper pays', status: 'closed', closedBy: [] }),
  ],
  tasks: [],
  decisionCount: 1,
});

beforeEach(() => {
  vi.mocked(getBacklogDecisions)
    .mockReset()
    .mockResolvedValue([{ text: 'Use cards only', who: 'ada', at: '2026-01-01T10:00:00.000Z' }]);
});

describe('BacklogSections', () => {
  it('folds the requirements and the decisions under their counts', async () => {
    render(<BacklogSections view={view} />, { wrapper: Wrapper });

    expect(screen.getByRole('button', { name: 'Requirements (2)' })).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('Label printed')).not.toBeInTheDocument();
    expect(screen.queryByText('Use cards only')).not.toBeInTheDocument();
    expect(getBacklogDecisions).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Decisions (1)' }));
    expect(await screen.findByText('Use cards only')).toBeInTheDocument();
    expect(getBacklogDecisions).toHaveBeenCalledWith('swarmloop');
    expect(screen.getByText(/^ada · /)).toBeInTheDocument();
  });

  it('shows each milestone its requirements with their marks and what closed them', async () => {
    render(<BacklogSections view={view} />, { wrapper: Wrapper });

    await userEvent.click(screen.getByRole('button', { name: 'Requirements (2)' }));

    expect(screen.getByRole('heading', { name: 'M4 · Shipping' })).toBeInTheDocument();
    expect(screen.getByText('Label printed')).toBeInTheDocument();
    expect(screen.getByText(/^open$/)).toBeInTheDocument();
    expect(screen.getByText(/closed · closed by hand/)).toBeInTheDocument();
  });

  it('adds a decision an event carries to the opened list and reads it once', async () => {
    render(<BacklogSections view={view} />, { wrapper: Wrapper });
    await userEvent.click(screen.getByRole('button', { name: 'Decisions (1)' }));
    await screen.findByText('Use cards only');

    const entry = {
      backlog: 'swarmloop',
      items: itemsPart({
        decisionCount: 2,
        decisions: [{ text: 'Ship on Friday', who: 'ada', at: '2026-01-02T10:00:00.000Z' }],
      }),
    };
    act(() => receive('backlog', entry));
    act(() => receive('backlog', entry));

    expect(await screen.findByText('Ship on Friday')).toBeInTheDocument();
    expect(screen.getAllByText('Ship on Friday')).toHaveLength(1);
    expect(getBacklogDecisions).toHaveBeenCalledTimes(1);
  });
});
