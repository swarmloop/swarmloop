import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { backlogFiguresView } from '../../test/fixtures/backlog-figures-fixtures';
import { mediaWidth } from '../../test/environment/viewport';
import { BacklogPicker } from './backlog-picker';
import { useSelectedBacklog } from './use-selected-backlog';

vi.mock('./use-selected-backlog', () => ({ useSelectedBacklog: vi.fn() }));

const select = vi.fn();
const backlogs = backlogFiguresView().backlogs;

function selectBacklogs(name: string | null, list = backlogs): void {
  vi.mocked(useSelectedBacklog).mockReturnValue({ name, backlogs: list, select });
}

beforeEach(() => {
  select.mockClear();
});

describe('BacklogPicker', () => {
  mediaWidth(1280);

  it('shows the selected backlog name on the button', () => {
    selectBacklogs(backlogs[1].backlog);
    render(<BacklogPicker onNewBacklog={vi.fn()} />);
    expect(screen.getByRole('button', { name: backlogs[1].backlog })).toBeInTheDocument();
  });

  it('lists the names only, marks the selected one and puts + New backlog under the list', async () => {
    selectBacklogs(backlogs[1].backlog);
    render(<BacklogPicker onNewBacklog={vi.fn()} />);
    await userEvent.click(screen.getByRole('button', { name: backlogs[1].backlog }));
    const items = within(screen.getByRole('menu')).getAllByRole('menuitem');
    expect(items.map((item) => item.textContent)).toEqual([...backlogs.map((entry) => entry.backlog), '+ New backlog']);
    expect(items[1]).toHaveClass('Mui-selected');
    expect(within(items[1]).getByTestId('CheckIcon')).toBeInTheDocument();
    expect(within(items[0]).queryByTestId('CheckIcon')).toBeNull();
  });

  it('calls select with the picked name and closes the list', async () => {
    selectBacklogs(backlogs[0].backlog);
    render(<BacklogPicker onNewBacklog={vi.fn()} />);
    await userEvent.click(screen.getByRole('button', { name: backlogs[0].backlog }));
    await userEvent.click(screen.getByRole('menuitem', { name: backlogs[1].backlog }));
    expect(select).toHaveBeenCalledWith(backlogs[1].backlog);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('calls onNewBacklog from + New backlog', async () => {
    selectBacklogs(backlogs[0].backlog);
    const onNewBacklog = vi.fn();
    render(<BacklogPicker onNewBacklog={onNewBacklog} />);
    await userEvent.click(screen.getByRole('button', { name: backlogs[0].backlog }));
    await userEvent.click(screen.getByRole('menuitem', { name: '+ New backlog' }));
    expect(onNewBacklog).toHaveBeenCalledTimes(1);
  });

  it('is named Backlog with no text when no name is shown but backlogs are listed', async () => {
    selectBacklogs(null);
    render(<BacklogPicker onNewBacklog={vi.fn()} />);
    const button = screen.getByRole('button', { name: 'Backlog' });
    expect(button).toHaveTextContent('');
    await userEvent.click(button);
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
      ...backlogs.map((entry) => entry.backlog),
      '+ New backlog',
    ]);
  });

  it('reads No backlog and lists only + New backlog when there are none', async () => {
    selectBacklogs(null, []);
    render(<BacklogPicker onNewBacklog={vi.fn()} />);
    await userEvent.click(screen.getByRole('button', { name: 'No backlog' }));
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['+ New backlog']);
  });
});

describe('BacklogPicker at 375 px', () => {
  mediaWidth(375);

  it('keeps a 40 px touch target', () => {
    selectBacklogs(backlogs[0].backlog);
    render(<BacklogPicker onNewBacklog={vi.fn()} />);
    expect(screen.getByRole('button', { name: backlogs[0].backlog })).toHaveStyle({ minHeight: '40px' });
  });
});
