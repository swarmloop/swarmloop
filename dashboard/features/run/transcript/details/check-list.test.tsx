import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { AttemptCheck } from '@contract/steps/step-events';
import { CheckList } from './check-list';

function check(extra: Partial<AttemptCheck>): AttemptCheck {
  return {
    name: 'Scan',
    app: 'CodeQL',
    status: 'failed',
    durationMs: 0,
    url: '',
    summary: '',
    annotations: [],
    ...extra,
  };
}

describe('CheckList', () => {
  it('says that a check with counts false does not count', () => {
    render(<CheckList checks={[check({ counts: false })]} />);
    expect(screen.getByText(/Scan · CodeQL · failed · does not count/)).toBeTruthy();
  });

  it('says nothing for a counted check or one from an older event', () => {
    render(<CheckList checks={[check({ counts: true }), check({ name: 'Old' })]} />);
    expect(screen.queryByText(/does not count/)).toBeNull();
  });
});
