import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mediaWidth } from '../../test/environment/viewport';
import { MainNav } from './main-nav';

let selected: string | null = null;
vi.mock('./use-selected-backlog', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useSelectedBacklog: () => ({ name: selected, backlogs: [], select: vi.fn() }),
}));

beforeEach(() => {
  selected = null;
});

describe('MainNav at 375 px', () => {
  mediaWidth(375);

  it('gives each link a 40 px touch target', () => {
    render(<MainNav />);
    for (const name of ['Overview', 'Runs', 'Backlogs', 'Statistics']) {
      expect(screen.getByRole('link', { name })).toHaveStyle({ minHeight: '40px' });
    }
  });
});

describe('MainNav at 1280 px', () => {
  mediaWidth(1280);

  it('sets no minimum height', () => {
    render(<MainNav />);
    expect(screen.getByRole('link', { name: 'Runs' })).not.toHaveStyle({ minHeight: '40px' });
  });

  it.each(['/runs', '/runs/run-x'])('links Runs to /runs and marks it on %s', (path) => {
    window.history.pushState(null, '', path);
    render(<MainNav />);

    expect(screen.getByRole('link', { name: 'Runs' })).toHaveAttribute('href', '/runs');
    expect(screen.getByRole('link', { name: 'Runs' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('link', { name: 'Backlogs' })).not.toHaveAttribute('aria-current');
  });

  it('lists Overview, Runs, Backlogs and Statistics in that order', () => {
    render(<MainNav />);

    expect(screen.getAllByRole('link').map((link) => link.textContent)).toEqual([
      'Overview',
      'Runs',
      'Backlogs',
      'Statistics',
    ]);
  });

  it('marks no link on /settings', () => {
    window.history.pushState(null, '', '/settings');
    render(<MainNav />);

    expect(screen.queryByRole('link', { current: 'page' })).not.toBeInTheDocument();
  });

  it('marks Overview on / alone', () => {
    window.history.pushState(null, '', '/');
    render(<MainNav />);

    expect(screen.getByRole('link', { current: 'page' })).toHaveTextContent('Overview');
  });

  it.each(['/stats', '/stats/checks'])('marks Statistics on %s', (path) => {
    window.history.pushState(null, '', path);
    render(<MainNav />);

    expect(screen.getByRole('link', { current: 'page' })).toHaveTextContent('Statistics');
  });

  it('marks Backlogs on a backlog page', () => {
    window.history.pushState(null, '', '/backlogs/shop');
    render(<MainNav />);

    expect(screen.getByRole('link', { name: 'Backlogs' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('link', { name: 'Runs' })).not.toHaveAttribute('aria-current');
  });

  it('carries the selected backlog: Runs gets the `in` word and Backlogs its own page', () => {
    selected = 'shop & co';
    render(<MainNav />);

    expect(screen.getByRole('link', { name: 'Runs' })).toHaveAttribute('href', '/runs?in=shop+%26+co');
    expect(screen.getByRole('link', { name: 'Backlogs' })).toHaveAttribute('href', '/backlogs/shop%20%26%20co');
    expect(screen.getByRole('link', { name: 'Overview' })).toHaveAttribute('href', '/?in=shop+%26+co');
    expect(screen.getByRole('link', { name: 'Statistics' })).toHaveAttribute('href', '/stats?in=shop+%26+co');
  });

  it('links Backlogs to the list when no backlog is selected', () => {
    render(<MainNav />);

    expect(screen.getByRole('link', { name: 'Backlogs' })).toHaveAttribute('href', '/backlogs');
  });
});
