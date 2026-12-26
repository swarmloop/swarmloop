import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ComponentProps } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { StepActions } from './step-actions';

function actions(overrides: Partial<ComponentProps<typeof StepActions>> = {}) {
  const props = {
    step: 'implement',
    state: 'waiting',
    replay: true,
    both: true,
    label: 'waiting',
    resumeLabel: 'Resume',
    resumeTip: 'Goes on from where the run stopped',
    ...overrides,
  };
  render(<StepActions {...props} />);
}

describe('StepActions Resume', () => {
  it('is the main button when the person alone moves the run, and sends the resume command', async () => {
    const onResume = vi.fn();
    actions({ onResume, resumeMain: true });

    await userEvent.click(screen.getByRole('button', { name: 'Resume' }));

    expect(onResume).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'Step menu' })).toBeNull();
  });

  it('is an item of the step menu with its effect, not a main button, when something else can move the run', async () => {
    const onResume = vi.fn();
    actions({
      onResume,
      resumeMain: false,
      resumeEffect: 'Resume starts the step again now instead of waiting for its next try.',
    });

    expect(screen.queryByRole('button', { name: 'Resume' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Step menu' }));
    const item = await screen.findByRole('menuitem', { name: /Resume/ });
    expect(item).toHaveTextContent('Resume starts the step again now instead of waiting for its next try.');
    await userEvent.click(item);

    expect(onResume).toHaveBeenCalledTimes(1);
  });

  it('closes the step menu with Escape and marks its button open while it shows', async () => {
    actions({ onResume: vi.fn(), resumeMain: false, resumeEffect: 'Resume starts the step again now.' });
    const button = screen.getByRole('button', { name: 'Step menu' });

    await userEvent.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'true');
    expect(await screen.findByRole('menuitem', { name: /Resume/ })).toBeInTheDocument();
    // The menu is placed under its button and never flips above it.
    expect(screen.getByRole('menu').closest('[data-popper-placement]')).toHaveAttribute(
      'data-popper-placement',
      'bottom-start',
    );
    await userEvent.keyboard('{Escape}');

    expect(screen.queryByRole('menuitem', { name: /Resume/ })).toBeNull();
    expect(button).toHaveAttribute('aria-expanded', 'false');
  });

  it('shows no Resume and no menu without onResume', () => {
    actions({ resumeMain: false });

    expect(screen.queryByRole('button', { name: 'Step menu' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Resume' })).toBeNull();
  });
});
