import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getBacklogDecisions } from '../../../lib/endpoints/backlog-endpoints';
import { QueryWrapper } from '../../../test/render/query-wrapper';
import { backlogView, milestone, requirement } from '../../../test/fixtures/backlog-fixtures';
import { BacklogSections } from './backlog-sections';

vi.mock('../../../lib/endpoints/backlog-endpoints', () => ({ getBacklogDecisions: vi.fn() }));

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
    render(<BacklogSections view={view} />, { wrapper: QueryWrapper });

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
    render(<BacklogSections view={view} />, { wrapper: QueryWrapper });

    await userEvent.click(screen.getByRole('button', { name: 'Requirements (2)' }));

    expect(screen.getByRole('heading', { name: 'M4 · Shipping' })).toBeInTheDocument();
    expect(screen.getByText('Label printed')).toBeInTheDocument();
    expect(screen.getByText(/^open$/)).toBeInTheDocument();
    expect(screen.getByText(/closed · closed by hand/)).toBeInTheDocument();
  });
});
