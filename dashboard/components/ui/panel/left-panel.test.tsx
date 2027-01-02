import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ThemeProvider } from '@mui/material/styles';
import { describe, expect, it, vi } from 'vitest';
import { theme } from '../../../lib/appearance/theme';
import { LeftPanel } from './left-panel';

function panel(props: Partial<React.ComponentProps<typeof LeftPanel>> = {}) {
  const onNew = vi.fn();
  render(
    <ThemeProvider theme={theme}>
      <LeftPanel title="Active runs" count={3} onNew={onNew} {...props}>
        <p>the rows</p>
      </LeftPanel>
    </ThemeProvider>,
  );
  return onNew;
}

describe('LeftPanel', () => {
  it('shows the title with its count in mono, and the rows', () => {
    panel();

    expect(screen.getByRole('heading', { name: 'Active runs 3' })).toBeInTheDocument();
    expect(screen.getByText('3')).toHaveStyle({ fontFamily: 'var(--font-mono)' });
    expect(screen.getByText('the rows')).toBeInTheDocument();
  });

  it('shows the title alone while the count is not known', () => {
    panel({ count: null });

    expect(screen.getByRole('heading', { name: 'Active runs' })).toBeInTheDocument();
  });

  it('draws no + New without onNew', () => {
    panel({ onNew: undefined });

    expect(screen.queryByRole('button', { name: '+ New' })).not.toBeInTheDocument();
  });

  it('calls onNew from + New', async () => {
    const onNew = panel();

    await userEvent.setup({ delay: null }).click(screen.getByRole('button', { name: '+ New' }));

    expect(onNew).toHaveBeenCalledTimes(1);
  });

  it('turns + New off and shows what to fix as its hover text when it is blocked', async () => {
    const onNew = panel({ newBlockedBy: 'start Docker' });

    const button = screen.getByRole('button', { name: '+ New' });
    await userEvent.setup({ delay: null, pointerEventsCheck: 0 }).click(button);

    expect(button).toBeDisabled();
    expect(screen.getByTitle('start Docker')).toBeInTheDocument();
    expect(onNew).not.toHaveBeenCalled();
  });

  it('fills the panel with surface.panel and shows the footer only when given', () => {
    panel({ footer: <span>the footer</span> });

    expect(screen.getByText('the footer')).toBeInTheDocument();
    expect(
      getComputedStyle(screen.getByRole('heading').parentElement?.parentElement?.parentElement as HTMLElement)
        .backgroundColor,
    ).toBe('var(--mui-palette-surface-panel)');
  });
});
