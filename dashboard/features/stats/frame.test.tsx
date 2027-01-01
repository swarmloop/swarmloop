import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { StatsFrame } from './frame';

function frame() {
  return render(
    <StatsFrame>
      <p>the page</p>
    </StatsFrame>,
  );
}

beforeEach(() => {
  window.history.pushState(null, '', '/stats?in=swarmloop');
});

describe('StatsFrame', () => {
  it('shows the heading, both tabs and the page, with Overview open on /stats', () => {
    frame();

    expect(screen.getByRole('heading', { level: 1, name: 'Statistics' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Overview', selected: true })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Checks and CI', selected: false })).toBeInTheDocument();
    expect(screen.getByRole('tabpanel', { name: 'Overview' })).toHaveTextContent('the page');
  });

  it('opens Checks and CI at /stats/checks, keeping the in word, as a new history entry', async () => {
    frame();
    const entries = window.history.length;

    await userEvent.click(screen.getByRole('tab', { name: 'Checks and CI' }));

    expect(window.location.pathname).toBe('/stats/checks');
    expect(window.location.search).toBe('?in=swarmloop');
    expect(window.history.length).toBe(entries + 1);
  });

  it('selects Checks and CI when the path names it, and goes back to /stats with the in word', async () => {
    window.history.pushState(null, '', '/stats/checks?in=swarmloop');
    frame();

    expect(screen.getByRole('tab', { name: 'Checks and CI', selected: true })).toBeInTheDocument();

    await userEvent.click(screen.getByRole('tab', { name: 'Overview' }));

    expect(window.location.pathname).toBe('/stats');
    expect(window.location.search).toBe('?in=swarmloop');
  });
});
