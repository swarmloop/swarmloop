import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { WorkingIcon } from './working-icon';

const css = (): string => [...document.querySelectorAll('style')].map((node) => node.textContent ?? '').join('\n');

describe('WorkingIcon', () => {
  it('is a filled dot that pulses and is still under reduced motion', () => {
    const { container } = render(<WorkingIcon />);

    const svg = container.querySelector('svg') as SVGElement;
    expect(container.querySelector('circle')?.getAttribute('fill')).toBe('currentColor');
    expect(container.querySelector('path')).toBeNull();
    expect(getComputedStyle(svg).animation).toMatch(/swarmloop-pulse/);
    expect(css()).toMatch(/prefers-reduced-motion: reduce\)\s*\{[^}]*animation:\s*none/);
  });

  it('draws a smaller dot by default and the bigger one for the lists', () => {
    const { container, rerender } = render(<WorkingIcon />);
    expect(container.querySelector('circle')?.getAttribute('r')).toBe('5');

    rerender(<WorkingIcon large />);
    expect(container.querySelector('circle')?.getAttribute('r')).toBe('8');
  });

  it('draws a still dashed circle for the dashed variant', () => {
    const { container } = render(<WorkingIcon dashed />);

    expect(container.querySelector('circle')?.getAttribute('stroke-dasharray')).not.toBeNull();
    expect(getComputedStyle(container.querySelector('svg') as SVGElement).animation).not.toMatch(/infinite/);
  });

  it('forwards its label', () => {
    const { getByRole } = render(<WorkingIcon titleAccess="Working" />);

    expect(getByRole('img', { name: 'Working' })).toBeInTheDocument();
  });
});
