import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { checksView } from '../../../test/fixtures/checks-fixtures';
import { TuningsCard } from './tunings-card';

describe('TuningsCard', () => {
  it('lists the tunings newest first, each title a link to its run, with before, after and runs after', () => {
    render(<TuningsCard view={checksView()} />);
    const rows = screen.getAllByRole('row').slice(1);
    expect(rows).toHaveLength(4);
    const first = within(rows[0]);
    const link = first.getByRole('link');
    expect(link.getAttribute('href')).toBe('/runs/tuning-4');
    expect(link.textContent).toContain('The cores a browser check holds');
    expect(first.getByText('59')).toBeTruthy();
    expect(first.getByText('50 min')).toBeTruthy();
    expect(first.getByText('23')).toBeTruthy();
    expect(first.getByText('42 min')).toBeTruthy();
    expect(first.getByText('4')).toBeTruthy();
    expect(first.getByText(/23 Dec/).textContent).toContain('17:55');
    expect(within(rows[3]).getByRole('link').getAttribute('href')).toBe('/runs/tuning-1');
  });

  it('says in one sentence that no tuning has merged', () => {
    render(<TuningsCard view={checksView({ tunings: [] })} />);
    expect(screen.getByText('No tuning has merged yet.')).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('says how many older tunings are not shown', () => {
    render(<TuningsCard view={checksView({ olderTunings: 2 })} />);
    expect(screen.getByText('2 older tunings are not shown.')).toBeTruthy();
  });
});
