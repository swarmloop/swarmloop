import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { overviewView } from '../../../../test/fixtures/overview-fixtures';
import { SendsBack } from './sends-back';

describe('SendsBack', () => {
  it('lists the sources as the server sends them, with checks and CI beside the reviewers', () => {
    render(<SendsBack sources={overviewView().returns} />);
    const names = screen.getAllByRole('listitem').map((item) => item.firstElementChild?.textContent);
    expect(names).toEqual([
      'Checks',
      'code reviewer',
      'CI',
      'requirements reviewer',
      'behavior reviewer',
      'quality reviewer (retired)',
    ]);
    const bars = screen.getAllByTestId('sends-back-bar');
    expect(bars.map((bar) => bar.dataset.kind)).toEqual([
      'check',
      'reviewer',
      'check',
      'reviewer',
      'reviewer',
      'reviewer',
    ]);
    expect(bars[0]).toHaveStyle({ backgroundColor: 'rgb(2, 136, 209)' });
    expect(bars[1]).toHaveStyle({ backgroundColor: 'var(--chart-active)' });
    expect(bars[0]).toHaveStyle({ width: '100%' });
    expect(bars[1]).toHaveStyle({ width: '75%' });
    expect(screen.getByText(/One return can name several sources/)).toBeInTheDocument();
  });

  it('says so when nothing sent work back', () => {
    render(<SendsBack sources={[]} />);
    expect(screen.getByText('Nothing sent work back')).toBeInTheDocument();
  });

  it('shows placeholders while the data comes', () => {
    render(<SendsBack sources={undefined} />);
    expect(screen.getAllByTestId('sends-back-placeholder')).toHaveLength(4);
  });
});
