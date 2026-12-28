import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { STATS_PAGE_30_DAYS } from '../../../../test/fixtures/stats-page-fixtures';
import { Money } from './money';

const { money } = STATS_PAGE_30_DAYS;

function renderMoney(spend: 'work' | 'step' | 'model' | 'effort' | 'agent', onSpend = vi.fn()) {
  render(<Money money={money} spend={spend} onSpend={onSpend} />);
  return { card: screen.getByRole('region', { name: 'Where the money goes' }), onSpend };
}

describe('Money', () => {
  it('shows every step, with its whole dollars and share, and no fold into more', () => {
    const { card } = renderMoney('step');

    expect(within(card).getAllByRole('listitem')).toHaveLength(money.step.length);
    expect(screen.getByRole('listitem', { name: 'implement: $1,419, 18%' })).toBeInTheDocument();
    expect(screen.getByRole('listitem', { name: 'regressions review (retired): $6, <1%' })).toBeInTheDocument();
    expect(within(card).queryByText(/more$/)).not.toBeInTheDocument();
  });

  it('names the report and the code reviewer apart, and adds up the rows that share a name', () => {
    const steps = [
      { name: 'code-review', usd: 100 },
      { name: 'code-review-code', usd: 50 },
      { name: 'code-review-report', usd: 25 },
    ];
    render(<Money money={{ ...money, step: steps }} spend="step" onSpend={vi.fn()} />);

    const card = screen.getByRole('region', { name: 'Where the money goes' });
    expect(
      within(card)
        .getAllByRole('listitem')
        .map((item) => item.getAttribute('aria-label')),
    ).toEqual(['review report: $125, 71%', 'code review: $50, 29%']);
  });

  it('shows the four groups of the work, in their order', () => {
    const { card } = renderMoney('work');

    const names = within(card)
      .getAllByRole('listitem')
      .map((item) => item.getAttribute('aria-label')?.split(':')[0]);
    expect(names).toEqual(['Reviewers', 'Writing code and fixes', 'Planning and research', 'Backlog planner']);
  });

  it('calls onSpend with the tab that was clicked', async () => {
    const { onSpend } = renderMoney('step');

    await userEvent.setup({ delay: null }).click(screen.getByRole('button', { name: 'Model' }));

    expect(onSpend).toHaveBeenCalledWith('model');
  });

  it('says nothing was spent when the work of the period is all zero', () => {
    const zero = { reviewers: 0, code: 0, planning: 0, backlogPlanner: 0 };
    render(<Money money={{ ...money, work: zero }} spend="work" onSpend={vi.fn()} />);

    expect(screen.getByText('Nothing was spent in this period.')).toBeInTheDocument();
    expect(screen.queryByRole('listitem')).not.toBeInTheDocument();
  });
});
