import { fireEvent, render, screen } from '@testing-library/react';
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
    const fill = link.closest('[data-nav]');

    expect(link).toHaveAttribute('aria-current', 'page');
    expect(fill).not.toBeNull();
    expect(getComputedStyle(fill as Element).backgroundColor).toBe('var(--mui-palette-surface-selected)');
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
    const idle = screen.getByRole('link').closest('[data-nav]') as Element;
    expect(getComputedStyle(idle).backgroundColor).not.toBe('var(--mui-palette-surface-selected)');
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

  it('keeps a link in its caption beside the row link, never inside it', () => {
    row({ href: '/runs/a', caption: <a href="/elsewhere">Elsewhere</a> });

    const links = screen.getAllByRole('link');
    expect(links).toHaveLength(2);
    for (const link of links) {
      expect(link.parentElement?.closest('a')).toBeNull();
    }
  });

  it('opens on Enter on the focused row and leaves a modified click on the title to the browser', async () => {
    const user = userEvent.setup({ delay: null });
    const onClick = vi.fn();
    const { container } = row({ href: '/runs/a', onClick });

    const rowButton = container.querySelector<HTMLElement>('[data-nav]');
    rowButton?.focus();
    await user.keyboard('{Enter}');
    expect(onClick).toHaveBeenCalledTimes(1);

    let cancelled = true;
    const watch = (event: Event): void => {
      cancelled = event.defaultPrevented;
      event.preventDefault();
    };
    container.addEventListener('click', watch);
    fireEvent.click(screen.getByRole('link'), { ctrlKey: true });
    container.removeEventListener('click', watch);

    expect(cancelled).toBe(false);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('focuses the row when its body is clicked and the title link when the title is clicked, and opens either way', async () => {
    const user = userEvent.setup({ delay: null });
    const onClick = vi.fn();
    const { container } = row({ href: '/runs/a', onClick, caption: 'code review · 5 min' });
    const rowButton = container.querySelector('[data-nav]');

    await user.click(screen.getByText('code review · 5 min'));
    expect(rowButton).toHaveFocus();

    await user.click(screen.getByRole('link'));
    expect(screen.getByRole('link')).toHaveFocus();
    expect(rowButton).not.toHaveFocus();
    expect(onClick).toHaveBeenCalledTimes(2);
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
