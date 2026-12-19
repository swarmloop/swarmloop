import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ThemeProvider } from '@mui/material/styles';
import { describe, expect, it, vi } from 'vitest';
import { theme } from '../../../lib/appearance/theme';
import { ListRow } from './list-row';

const SEGMENTS = [{ key: 'merged', value: 2, color: 'success.main', label: 'merged' }];

function row(props: Partial<React.ComponentProps<typeof ListRow>> = {}) {
  return render(
    <ThemeProvider theme={theme}>
      <ListRow icon={<span>icon</span>} title="Add the thing" selected={false} {...props} />
    </ThemeProvider>,
  );
}

describe('ListRow', () => {
  it('draws the icon, the title clamped to two lines, the figure in mono and the caption', () => {
    row({ figure: '3/5', caption: 'code review · 5 min' });

    expect(screen.getByText('icon')).toBeInTheDocument();
    expect(screen.getByText('Add the thing')).toHaveStyle('-webkit-line-clamp: 2');
    expect(screen.getByText('Add the thing')).toHaveStyle({ overflow: 'hidden' });
    expect(screen.getByText('3/5')).toHaveStyle({ fontFamily: 'var(--font-mono)' });
    expect(screen.getByText('code review · 5 min')).toBeInTheDocument();
  });

  it('fills a selected row with surface.selected and edges it with a 3 px primary bar, and a row not selected has neither', () => {
    const { rerender } = row({ selected: true, href: '/runs/a' });
    const link = screen.getByRole('link');

    expect(link).toHaveAttribute('aria-current', 'page');
    expect(getComputedStyle(link).backgroundColor).toBe('var(--mui-palette-surface-selected)');
    const edge = [...document.styleSheets]
      .flatMap((sheet) => [...sheet.cssRules])
      .map((rule) => rule.cssText)
      .filter((text) => text.includes('Mui-selected::before'))
      .join(' ');
    expect(edge).toContain('width: 3px');
    expect(edge).toContain('background-color: var(--mui-palette-primary-main)');

    rerender(
      <ThemeProvider theme={theme}>
        <ListRow icon={null} title="Add the thing" selected={false} href={'/runs/a'} />
      </ThemeProvider>,
    );
    expect(screen.getByRole('link')).not.toHaveAttribute('aria-current');
    expect(getComputedStyle(screen.getByRole('link')).backgroundColor).not.toBe('var(--mui-palette-surface-selected)');
  });

  it('is a link with an href and a button without one, and calls onClick', async () => {
    const user = userEvent.setup({ delay: null });
    const onClick = vi.fn();
    const { unmount } = row({ href: '/runs/a', onClick });

    await user.click(screen.getByRole('link'));
    expect(screen.getByRole('link')).toHaveAttribute('href', '/runs/a');
    expect(onClick).toHaveBeenCalledTimes(1);
    unmount();

    row({ onClick });
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  it('draws the thin bar only when it has one', () => {
    const { unmount } = row({ bar: { segments: SEGMENTS, label: 'Milestone 2' } });
    expect(screen.getByRole('img', { name: /^Milestone 2/ })).toBeInTheDocument();
    expect(screen.getByTestId('segments-track')).toHaveStyle({ height: '3px' });
    unmount();

    row();
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
  });
});
