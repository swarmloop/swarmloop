import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { backlogView, milestone, requirement } from '../../../test/fixtures/backlog-fixtures';
import { BacklogSections } from './backlog-sections';

const view = backlogView({
  milestones: [milestone(), milestone({ number: 4, title: 'Shipping', status: 'proposed' })],
  requirements: [
    requirement({ ref: 'M4.R1', milestone: 4, text: 'Label printed', status: 'open' }),
    requirement({ ref: 'M3.R1', text: 'A shopper pays', status: 'closed', closedBy: [] }),
  ],
  tasks: [],
  lastDecisionId: 1,
});

describe('BacklogSections', () => {
  it('folds the requirements under their count and has no Decisions section', async () => {
    render(<BacklogSections view={view} />);

    expect(screen.getByRole('button', { name: 'Requirements (2)' })).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('Label printed')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Decisions/ })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Requirements (2)' }));
    expect(screen.getByText('Label printed')).toBeInTheDocument();
    expect(screen.queryByText('Use cards only')).not.toBeInTheDocument();
  });

  it('shows each milestone its requirements with their marks and what closed them', async () => {
    render(<BacklogSections view={view} />);

    await userEvent.click(screen.getByRole('button', { name: 'Requirements (2)' }));

    expect(screen.getByRole('heading', { name: 'M4 · Shipping' })).toBeInTheDocument();
    expect(screen.getByText('Label printed')).toBeInTheDocument();
    expect(screen.getByText(/^open$/)).toBeInTheDocument();
    expect(screen.getByText(/closed · closed by hand/)).toBeInTheDocument();
  });

  it('names the titles of the tasks that closed a requirement, whatever milestone they sit in', async () => {
    const closed = backlogView({
      requirements: [
        requirement({
          status: 'closed',
          closedBy: [
            { slug: 'card-form', title: 'Card form', key: 'run-card' },
            { slug: 'receipt', title: 'Receipt page', key: 'run-receipt' },
          ],
        }),
      ],
      tasks: [],
    });
    render(<BacklogSections view={closed} />);

    await userEvent.click(screen.getByRole('button', { name: 'Requirements (1)' }));

    expect(screen.getByText(/closed · closed by Card form, Receipt page/)).toBeInTheDocument();
  });

  it('links the newest report of the last closing task beside the Requirements heading, once', () => {
    const closed = backlogView({
      requirements: [
        requirement({
          ref: 'M3.R1',
          status: 'closed',
          closedBy: [
            { slug: 'card-form', title: 'Card form', key: 'run-card' },
            { slug: 'receipt', title: 'Receipt page', key: 'run-receipt' },
          ],
        }),
        requirement({
          ref: 'M3.R2',
          status: 'closed',
          closedBy: [{ slug: 'receipt', title: 'Receipt page', key: 'run-receipt' }],
        }),
      ],
      tasks: [],
    });
    render(<BacklogSections view={closed} />);

    const links = screen.getAllByRole('link');
    expect(links).toHaveLength(1);
    expect(links[0]).toHaveAccessibleName('Newest report of Receipt page');
    expect(links[0]).toHaveAttribute('href', '/runs/run-receipt/reports');
  });

  it('shows no report link when no task closed a requirement', () => {
    render(<BacklogSections view={view} />);

    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });
});
