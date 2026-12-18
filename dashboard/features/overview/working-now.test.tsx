import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { overviewScopes } from '../../test/fixtures/overview-scopes';
import { WorkingNow } from './working-now';

const [inshop] = overviewScopes();
const [task, epic] = inshop.working.runs;

describe('WorkingNow', () => {
  it('shows a task with its stage words, the current one marked, and how often it was sent back', () => {
    const { container } = render(<WorkingNow runs={[task]} />);
    expect(screen.getByText('Sync the deal stages')).toBeInTheDocument();
    expect(screen.getByText('$3.40')).toBeInTheDocument();
    expect(screen.getByText('implement')).toHaveAttribute('data-current', 'true');
    expect(screen.getByText('plan')).not.toHaveAttribute('data-current');
    expect(screen.getByRole('img', { name: 'Steps: phases done 1, now implement, phases left 3' })).toBeInTheDocument();
    expect(container).toHaveTextContent('plan·implement·checks·three reviews·merge·sent back 7 times');
  });

  it('shows an epic with its subtask bar and the words of its counts', () => {
    const { container } = render(<WorkingNow runs={[epic]} />);
    expect(container).toHaveTextContent('epic of 7 subtasks · 5 merged, 1 running');
    expect(
      screen.getByRole('img', { name: 'Move the contact history: merged 5, running 1, waiting 1' }),
    ).toBeInTheDocument();
  });

  it('says one subtask in the singular for an epic of one', () => {
    const subtasks = { merged: 0, running: 1, waiting: 0, total: 1 };
    const { container } = render(<WorkingNow runs={[{ ...epic, subtasks }]} />);
    expect(container).toHaveTextContent('epic of 1 subtask · 0 merged, 1 running');
    expect(container).not.toHaveTextContent('1 subtasks');
  });

  it('adds the returns to an epic once above 0', () => {
    const { container } = render(<WorkingNow runs={[{ ...epic, sentBack: 2 }]} />);
    expect(container).toHaveTextContent('epic of 7 subtasks · 5 merged, 1 running · sent back 2 times');
  });

  it('draws no bar for a task with no current step', () => {
    const steps = { names: [], current: 0 };
    const { container } = render(<WorkingNow runs={[{ ...task, steps }]} />);
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    expect(container).toHaveTextContent('sent back 7 times');
  });

  it('shows at most two cards and says when nothing runs', () => {
    const { rerender } = render(<WorkingNow runs={[task, epic, { ...task, key: 'third' }]} />);
    expect(within(screen.getByRole('list')).getAllByRole('listitem')).toHaveLength(2);
    rerender(<WorkingNow runs={[]} />);
    expect(screen.getByText('Nothing is running now')).toBeInTheDocument();
  });

  it('says sent back once for one return', () => {
    const { container } = render(<WorkingNow runs={[{ ...task, sentBack: 1 }]} />);
    expect(container).toHaveTextContent('sent back 1 time');
    expect(container).not.toHaveTextContent('sent back 1 times');
  });
});
