import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { overviewView } from '../../../../test/fixtures/overview-fixtures';
import { Money } from './money';

describe('Money', () => {
  it('shows one bar and four lines with their dollars and percentages', () => {
    render(<Money spend={overviewView().money} />);
    expect(screen.getAllByRole('img')).toHaveLength(1);
    const lines = screen.getAllByRole('listitem').map((line) => line.textContent);
    expect(lines).toEqual([
      'Reviewers with their report$14.30 · 26%',
      'Writing code and fixing returns$31.20 · 57%',
      'Planning and research$6.40 · 12%',
      'Backlog planner$3.30 · 6%',
    ]);
  });

  it('shows placeholders while the data comes', () => {
    render(<Money spend={undefined} />);
    expect(screen.getAllByTestId('money-placeholder')).toHaveLength(5);
  });
});
