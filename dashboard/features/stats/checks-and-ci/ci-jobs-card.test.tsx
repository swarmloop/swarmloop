import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { checksView } from '../../../test/fixtures/checks-fixtures';
import { CiJobsCard } from './ci-jobs-card';

describe('CiJobsCard', () => {
  it('lists the 7 jobs and says only the first ends last', () => {
    render(<CiJobsCard view={checksView()} />);
    const rows = screen.getAllByRole('row').slice(1);
    expect(rows).toHaveLength(7);
    expect(rows[0].textContent).toContain('server-test');
    expect(rows[0].textContent).toContain('ends last, so CI takes as long as it does');
    expect(screen.getAllByText(/ends last/)).toHaveLength(1);
    expect(screen.getByText('21.3 min')).toBeTruthy();
    expect(screen.getAllByText('17.7 min')).toHaveLength(2);
  });

  it('counts the jobs under a minute in the sentence', () => {
    render(<CiJobsCard view={checksView()} />);
    expect(screen.getByText(/7 more jobs take under a minute each/)).toBeTruthy();
  });
});
