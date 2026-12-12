import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ProgressBar } from './progress-bar';

const COUNTS = { done: 3, running: 2, waiting: 4, blocked: 1 };

describe('ProgressBar', () => {
  it('sizes each segment by its count', () => {
    const { container } = render(<ProgressBar counts={COUNTS} label="3 of 10 tasks merged" />);

    const flex = (key: string) => getComputedStyle(container.querySelector(`[data-segment="${key}"]`)!).flexGrow;
    expect([flex('done'), flex('running'), flex('waiting'), flex('blocked')]).toEqual(['3', '2', '4', '1']);
  });

  it('is an image with the label for its words', () => {
    render(<ProgressBar counts={COUNTS} label="3 of 10 tasks merged" />);

    expect(screen.getByRole('img', { name: '3 of 10 tasks merged' })).toBeInTheDocument();
  });

  it('is 10 high by default and 3 high when thin', () => {
    const { rerender } = render(<ProgressBar counts={COUNTS} label="bar" />);
    expect(screen.getByRole('img')).toHaveStyle({ height: '10px' });

    rerender(<ProgressBar counts={COUNTS} label="bar" size="thin" />);
    expect(screen.getByRole('img')).toHaveStyle({ height: '3px' });
  });
});
