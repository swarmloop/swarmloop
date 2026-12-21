import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ThemeProvider } from '@mui/material/styles';
import { describe, expect, it } from 'vitest';
import { theme } from '../../../lib/appearance/theme';
import { SubtaskRow } from './subtask-row';
import { TaskRow, type TaskRowProps } from './task-row';

function row(props: Partial<TaskRowProps> = {}): void {
  render(<TaskRow title="Pay by card" href="/runs/run-1" icon={<span>icon</span>} {...props} />);
}

describe('TaskRow', () => {
  it('links the title to its href and shows the slug, caption, time, money and bar', () => {
    row({ slug: 'pay-by-card', caption: '3 subtasks', time: '6 h 13 min', money: '$1.50', bar: <div>the bar</div> });
    expect(screen.getByRole('link', { name: 'Pay by card' })).toHaveAttribute('href', '/runs/run-1');
    expect(screen.getByText('pay-by-card')).toBeInTheDocument();
    expect(screen.getByText('3 subtasks')).toBeInTheDocument();
    expect(screen.getByText('6 h 13 min')).toBeInTheDocument();
    expect(getComputedStyle(screen.getByText('6 h 13 min')).fontFamily).not.toContain('--font-mono');
    expect(getComputedStyle(screen.getByText('$1.50')).fontFamily).toContain('--font-mono');
    expect(screen.getByText('the bar')).toBeInTheDocument();
    expect(screen.getByText('icon')).toBeInTheDocument();
  });

  it('shows the tag after the slug in the mono style, and no tag when none is given', () => {
    row({ slug: 'pay-by-card', tag: 'M8' });
    expect(getComputedStyle(screen.getByText('M8')).fontFamily).toContain('--font-mono');
    expect(screen.getByText('pay-by-card').compareDocumentPosition(screen.getByText('M8'))).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
  });

  it('shows no tag without one', () => {
    row({ slug: 'pay-by-card' });
    expect(screen.queryByText('M8')).not.toBeInTheDocument();
  });

  it('shows only the figures it is given and an empty cell where there is no toggle', () => {
    row();
    expect(screen.queryByText('$1.50')).not.toBeInTheDocument();
    expect(screen.getByTestId('toggle-cell')).toBeEmptyDOMElement();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('shows and hides its children with the toggle', async () => {
    row({ toggle: true, children: <p>the subtasks</p> });
    expect(screen.queryByText('the subtasks')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Show subtasks of Pay by card' }));
    expect(screen.getByText('the subtasks')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Hide subtasks of Pay by card' }));
    expect(screen.queryByText('the subtasks')).not.toBeInTheDocument();
  });

  it('draws the handle in place of the toggle and the aside and menu slots', () => {
    row({
      toggle: true,
      handle: <button type="button">drag</button>,
      aside: <span>waits for x</span>,
      menu: <button type="button">menu</button>,
    });
    expect(screen.getByRole('button', { name: 'drag' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /subtasks of/ })).not.toBeInTheDocument();
    expect(screen.getByText('waits for x')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'menu' })).toBeInTheDocument();
  });

  it('fills a running row with the running surface and leaves another row unfilled', () => {
    const { container, rerender } = render(
      <ThemeProvider theme={theme}>
        <TaskRow title="A" href="/runs/a" icon={null} />
      </ThemeProvider>,
    );
    const first = (): Element => container.firstElementChild as Element;
    expect(getComputedStyle(first()).backgroundColor).toBe('rgba(0, 0, 0, 0)');
    rerender(
      <ThemeProvider theme={theme}>
        <TaskRow title="A" href="/runs/a" icon={null} running />
      </ThemeProvider>,
    );
    expect(getComputedStyle(first()).backgroundColor).toBe('var(--mui-palette-surface-running)');
  });
});

describe('SubtaskRow', () => {
  it('shows its icon, its title as the link to its run and its money', () => {
    render(
      <ul>
        <SubtaskRow title="Move notes" href="/runs/run-n" icon={<span>icon</span>} money="$0.50" />
      </ul>,
    );
    const item = within(screen.getByRole('listitem'));
    expect(item.getByRole('link', { name: 'Move notes' })).toHaveAttribute('href', '/runs/run-n');
    expect(item.getByText('$0.50')).toBeInTheDocument();
  });
});
