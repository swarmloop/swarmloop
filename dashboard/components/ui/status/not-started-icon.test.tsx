import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { NotStartedIcon } from './not-started-icon';

describe('NotStartedIcon', () => {
  it('draws a hollow circle, not a filled dot', () => {
    render(<NotStartedIcon titleAccess="Not started" />);

    const circle = screen.getByRole('img', { name: 'Not started' }).querySelector('circle');
    expect(circle).toHaveAttribute('fill', 'none');
    expect(circle).toHaveAttribute('stroke', 'currentColor');
  });
});
