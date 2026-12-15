import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { passFailure } from '../../../test/fixtures/pass-failure';
import { PassFailureNote } from './pass-failure-note';

const failure = passFailure({ message: 'implement failed: record.proof.join is not a function (E-abcd1234)' });

describe('PassFailureNote', () => {
  it('says since when the last pass failed, with the first line and the id in mono', () => {
    render(<PassFailureNote failure={failure} />);

    expect(screen.getByText(/Last pass failed since/)).toHaveTextContent(
      'implement failed: record.proof.join is not a function E-abcd1234',
    );
    expect(screen.getByText('E-abcd1234')).toHaveStyle({ fontFamily: 'var(--font-mono)' });
  });

  it('shows nothing without a failure', () => {
    const { container } = render(<PassFailureNote failure={null} />);

    expect(container).toBeEmptyDOMElement();
  });
});
