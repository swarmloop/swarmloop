import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { checksView } from '../../../test/fixtures/checks-fixtures';
import { ChecksCard } from './checks-card';

function colorOf(element: HTMLElement): string {
  return getComputedStyle(element).color;
}

describe('ChecksCard', () => {
  it('lists the 9 checks in the given order and explains the colour', () => {
    render(<ChecksCard view={checksView()} />);
    const rows = screen.getAllByRole('row').slice(1);
    expect(rows).toHaveLength(9);
    expect(within(rows[0]).getByText('dashboard browser')).toBeTruthy();
    expect(within(rows[8]).getByText('dashboard tree')).toBeTruthy();
    expect(screen.getByText(/Orange is at least one and a half times worse/)).toBeTruthy();
  });

  it('colours only the flagged values', () => {
    render(<ChecksCard view={checksView()} />);
    const browser = screen.getAllByRole('row')[1];
    const structure = screen.getAllByRole('row')[8];
    const flagged = colorOf(within(browser).getByText('6.3 min'));
    expect(colorOf(within(browser).getByText('54%'))).toBe(flagged);
    expect(colorOf(within(browser).getByText('8.5 min'))).not.toBe(flagged);
    expect(colorOf(within(structure).getByText('0.2 min'))).not.toBe(flagged);
    expect(colorOf(within(browser).getByText('3.0 min'))).not.toBe(flagged);
  });
});
