import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { when } from '../../../../../lib/format/format';
import { TaskDecisions } from './decisions';

describe('TaskDecisions', () => {
  it('shows a decision with its task and time, its text as markdown, and its ids only in a tooltip', () => {
    render(
      <TaskDecisions
        decisions={[
          { task: 'Store times', at: '2026-11-21T08:18:04.107Z', text: 'use `UTC`', taskId: 'a', item: 'r1' },
        ]}
      />,
    );

    const decisions = screen.getByRole('region', { name: 'Decisions' });
    expect(decisions).toHaveTextContent('Decisions');
    expect(within(decisions).getByText('UTC').tagName).toBe('CODE');
    expect(decisions).toHaveTextContent(`Store times · ${when('2026-11-21T08:18:04.107Z')} · use UTC`);
    expect(decisions).not.toHaveTextContent('2026-11-21T08');
    expect(decisions).not.toHaveTextContent('r1');
    expect(within(decisions).getByLabelText('task a · decision r1 · 2026-11-21T08:18:04.107Z')).toBeInTheDocument();
  });

  it('leaves the time out of a decision with none, and folds more than six decisions', async () => {
    const decisions = Array.from({ length: 7 }, (_, index) => ({
      task: 'Plan',
      at: null,
      text: `choice ${index}`,
      taskId: '',
      item: null,
    }));
    render(<TaskDecisions decisions={decisions} />);
    const region = screen.getByRole('region', { name: 'Decisions' });

    expect(region).toHaveTextContent('Plan · choice 0');
    expect(region).not.toHaveTextContent('choice 6');
    await userEvent.setup({ delay: null }).click(screen.getByRole('button', { name: 'Show all' }));
    expect(region).toHaveTextContent('choice 6');
  });
});
