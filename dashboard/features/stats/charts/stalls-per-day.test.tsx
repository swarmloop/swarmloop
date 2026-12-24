import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { statsView } from '../../../test/fixtures/fixtures';
import { StallsPerDay } from './stalls-per-day';

describe('StallsPerDay', () => {
  it('shows the stall totals the server sends, not a sum of its days', () => {
    const { days } = statsView();
    render(
      <StallsPerDay
        days={days}
        stalls={{ count: 9, stalledMs: 600_000, byKind: { 'server-blocked': 6, 'host-paused': 3 } }}
      />,
    );

    expect(screen.getByText('9 stalls · 10 min')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Server stalls per day, 9 in all' })).toBeInTheDocument();
    expect(screen.getByText('server blocked').parentElement).toHaveTextContent('6');
    expect(screen.getByText('machine paused').parentElement).toHaveTextContent('3');
  });

  it('keeps stacking each day by its own stalls', () => {
    const { days } = statsView();
    render(
      <StallsPerDay
        days={days}
        stalls={{ count: 3, stalledMs: 0, byKind: { 'server-blocked': 2, 'host-paused': 1 } }}
      />,
    );

    expect(screen.getByLabelText('Mon, Nov 9: 2 server blocked, 1 machine paused')).toBeInTheDocument();
  });
});
