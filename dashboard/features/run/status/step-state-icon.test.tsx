import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { StepStateIcon } from './step-state-icon';

describe('StepStateIcon', () => {
  it('renders the dashed circle for a preparing step and the dot for a working one', () => {
    const state = (icon: 'working' | 'preparing') => ({ icon, tone: 'working' as const, label: icon });
    const { container, rerender } = render(<StepStateIcon state={state('preparing') as never} />);
    expect(container.querySelector('circle')).not.toBeNull();

    rerender(<StepStateIcon state={state('working') as never} />);
    expect(container.querySelector('circle')?.getAttribute('stroke-dasharray')).toBeNull();
    expect(container.querySelector('circle')?.getAttribute('fill')).toBe('currentColor');
  });
});
