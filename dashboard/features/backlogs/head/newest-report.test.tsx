import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { backlogView, task } from '../../../test/fixtures/backlog-fixtures';
import { NewestReport } from './newest-report';

const merged = (slug: string, key: string, mergedAt: string, milestone = 3) =>
  task({ slug, key: `${slug}-key`, title: slug, status: 'merged', runKey: key, mergedAt, milestone });

describe('NewestReport', () => {
  it('links the report of the task merged last among the shown tasks, once', () => {
    const view = backlogView({
      tasks: [
        merged('card-form', 'run-card', '2026-01-02T10:00:00.000Z'),
        merged('receipt', 'run-receipt', '2026-01-03T10:00:00.000Z'),
        merged('other-milestone', 'run-other', '2026-01-09T10:00:00.000Z', 4),
      ],
    });
    render(<NewestReport view={view} selection={3} />);

    const links = screen.getAllByRole('link');
    expect(links).toHaveLength(1);
    expect(links[0]).toHaveAccessibleName('Newest report of receipt');
    expect(links[0]).toHaveAttribute('href', '/runs/run-receipt/reports');
  });

  it('shows no report link while no shown task has merged', () => {
    render(<NewestReport view={backlogView({ tasks: [task({ status: 'running' })] })} selection={3} />);

    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });
});
