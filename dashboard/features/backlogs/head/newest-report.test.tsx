import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { backlogView, requirement } from '../../../test/fixtures/backlog-fixtures';
import { NewestReport } from './newest-report';

describe('NewestReport', () => {
  it('links the newest report of the last closing task, once', () => {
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
    render(<NewestReport view={closed} />);

    const links = screen.getAllByRole('link');
    expect(links).toHaveLength(1);
    expect(links[0]).toHaveAccessibleName('Newest report of Receipt page');
    expect(links[0]).toHaveAttribute('href', '/runs/run-receipt/reports');
  });

  it('shows no report link when no task closed a requirement', () => {
    render(<NewestReport view={backlogView({ requirements: [requirement({ closedBy: [] })], tasks: [] })} />);

    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });
});
