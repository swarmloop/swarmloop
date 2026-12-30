import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { overviewScopes } from '../../test/fixtures/overview-scopes';
import { WorkingNow } from './working-now';

vi.mock('../backlogs', () => ({
  EpicSubtasks: ({ name, slug }: { name: string; slug: string }) => <p>{`lines of ${name}/${slug}`}</p>,
}));

const [inshop] = overviewScopes();
const [task, epic] = inshop.working.runs;

describe('WorkingNow', () => {
  it('shows a task with its stage words, the current one marked, and how often it was sent back', () => {
    const { container } = render(<WorkingNow runs={[task]} backlog={null} />);
    expect(screen.getByText('Sync the deal stages')).toBeInTheDocument();
    expect(screen.getByText('$3.40')).toBeInTheDocument();
    expect(screen.getByText('implement')).toHaveAttribute('data-current', 'true');
    expect(screen.getByText('plan')).not.toHaveAttribute('data-current');
    expect(screen.getByRole('img', { name: 'Steps: phases done 1, now implement, phases left 3' })).toBeInTheDocument();
    expect(container).toHaveTextContent('plan·implement·checks·three reviews·merge·sent back 7 times');
  });

  it('shows an epic with its subtask bar and the words of its counts', () => {
    const { container } = render(<WorkingNow runs={[epic]} backlog={null} />);
    expect(container).toHaveTextContent('7 subtasks · 5 merged');
    expect(
      screen.getByRole('img', { name: 'Move the contact history: merged 5, running 1, waiting 1' }),
    ).toBeInTheDocument();
  });

  it('says one subtask in the singular for an epic of one', () => {
    const subtasks = { merged: 0, running: 1, waiting: 0, total: 1 };
    const { container } = render(<WorkingNow runs={[{ ...epic, subtasks }]} backlog={null} />);
    expect(container).toHaveTextContent('1 subtask · 0 merged');
    expect(container).not.toHaveTextContent('1 subtasks');
  });

  it('adds the returns to an epic once above 0', () => {
    const { container } = render(<WorkingNow runs={[{ ...epic, sentBack: 2 }]} backlog={null} />);
    expect(container).toHaveTextContent('7 subtasks · 5 merged · sent back 2 times');
  });

  it('draws no bar for a task with no current step', () => {
    const steps = { names: [], current: 0 };
    const { container } = render(<WorkingNow runs={[{ ...task, steps }]} backlog={null} />);
    expect(screen.queryByRole('img', { name: /Steps/ })).not.toBeInTheDocument();
    expect(container).toHaveTextContent('sent back 7 times');
  });

  it('lists every running task as a row linking to its run, with its money, and says when nothing runs', () => {
    const { rerender } = render(
      <WorkingNow runs={[task, epic, { ...task, key: 'third', title: 'Third' }]} backlog={null} />,
    );
    const rows = within(screen.getByRole('list')).getAllByRole('listitem');
    expect(rows).toHaveLength(3);
    expect(within(rows[0]).getByRole('link', { name: 'Sync the deal stages' })).toHaveAttribute(
      'href',
      `/runs/${task.key}`,
    );
    expect(within(rows[0]).getByText('$3.40')).toBeInTheDocument();
    rerender(<WorkingNow runs={[]} backlog={null} />);
    expect(screen.getByText('Nothing is running now')).toBeInTheDocument();
  });

  it('labels the card with the count it is given, or the number of runs when none is given, and links see all', () => {
    const { rerender } = render(<WorkingNow runs={[task, epic]} backlog={null} />);
    expect(screen.getByRole('heading', { name: 'Working now 2' })).toBeInTheDocument();
    rerender(<WorkingNow runs={[task, epic]} count={9} backlog={null} />);
    expect(screen.getByRole('heading', { name: 'Working now 9' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'see all' })).toHaveAttribute('href', '/runs?show=active');
    rerender(<WorkingNow runs={[task, epic]} backlog="inshop" />);
    expect(screen.getByRole('link', { name: 'see all' })).toHaveAttribute('href', '/runs?show=active&backlog=inshop');
  });

  it('unfolds an epic that has a slug into the lines the page draws for it', async () => {
    render(<WorkingNow runs={[task, { ...epic, slug: 'move-history', backlog: 'inshop' }]} backlog={null} />);
    expect(screen.getAllByRole('button', { name: /subtasks of/ })).toHaveLength(1);
    await userEvent.click(screen.getByRole('button', { name: `Show subtasks of ${epic.title}` }));
    expect(screen.getByText('lines of inshop/move-history')).toBeInTheDocument();
  });

  it('offers no unfold for an epic without a slug or without a backlog name', () => {
    const { rerender } = render(<WorkingNow runs={[{ ...epic, slug: null, backlog: 'inshop' }]} backlog={null} />);
    expect(screen.queryByRole('button', { name: /subtasks of/ })).not.toBeInTheDocument();
    rerender(<WorkingNow runs={[{ ...epic, slug: 'move-history' }]} backlog={null} />);
    expect(screen.queryByRole('button', { name: /subtasks of/ })).not.toBeInTheDocument();
  });

  it('shows each row its slug in mono and the time since it started, none for a run without a slug', () => {
    const now = Date.parse('2026-12-01T14:13:00.000Z');
    const runs = [
      { ...task, startedAt: '2026-12-01T08:00:00.000Z' },
      { ...epic, slug: null, startedAt: '2026-12-01T13:50:00.000Z' },
    ];
    render(<WorkingNow runs={runs} now={now} backlog={null} />);
    const [first, second] = within(screen.getByRole('list')).getAllByRole('listitem');
    expect(within(first).getByText('sync-deal-stages')).toHaveStyle({ fontFamily: 'var(--font-mono)' });
    expect(within(first).getByText('6 h 13 min')).toBeInTheDocument();
    expect(within(second).getByText('23 min')).toBeInTheDocument();
    expect(within(second).queryByText('move-contact-history')).not.toBeInTheDocument();
  });

  it('says sent back once for one return', () => {
    const { container } = render(<WorkingNow runs={[{ ...task, sentBack: 1 }]} backlog={null} />);
    expect(container).toHaveTextContent('sent back 1 time');
    expect(container).not.toHaveTextContent('sent back 1 times');
  });
});
