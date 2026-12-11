import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { STEPS } from '@contract/steps/steps';
import { overviewScopes } from '../../test/fixtures/overview-scopes';
import { WorkingNow } from './working-now';

const [inshop] = overviewScopes();
const [task, epic] = inshop.working.runs;

describe('WorkingNow', () => {
  it('shows a task with its step bar in stepLabel words and how often it was sent back', () => {
    render(<WorkingNow runs={[task]} />);
    expect(screen.getByText('Sync the deal stages')).toBeInTheDocument();
    expect(screen.getByText('$3.40')).toBeInTheDocument();
    const current = STEPS.indexOf('implement');
    expect(
      screen.getByRole('img', {
        name: `Sync the deal stages: steps done ${current}, now implement, steps left ${STEPS.length - current - 1}`,
      }),
    ).toBeInTheDocument();
    expect(screen.getAllByTestId('segment').map((s) => s.dataset.key)).toEqual(['done', 'current', 'left']);
    expect(screen.getByText('sent back 7 times')).toBeInTheDocument();
  });

  it('shows an epic with its subtask bar', () => {
    render(<WorkingNow runs={[epic]} />);
    expect(screen.getByText('5 merged, 1 running')).toBeInTheDocument();
    expect(
      screen.getByRole('img', { name: 'Move the contact history: merged 5, running 1, waiting 1' }),
    ).toBeInTheDocument();
  });

  it('shows at most two cards and says when nothing runs', () => {
    const { rerender } = render(<WorkingNow runs={[task, epic, { ...task, key: 'third' }]} />);
    expect(within(screen.getByRole('list')).getAllByRole('listitem')).toHaveLength(2);
    rerender(<WorkingNow runs={[]} />);
    expect(screen.getByText('Nothing is running now')).toBeInTheDocument();
  });

  it('says sent back once for one return', () => {
    render(<WorkingNow runs={[{ ...task, sentBack: 1 }]} />);
    expect(screen.getByText('sent back 1 time')).toBeInTheDocument();
  });
});
