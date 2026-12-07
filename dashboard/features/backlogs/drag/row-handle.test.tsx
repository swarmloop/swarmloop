import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mediaWidth } from '../../../test/environment/viewport';
import { DragHandle } from './row-handle';

function handle(onDrop = vi.fn(), index = 1): void {
  render(
    <>
      <div data-drag-group="M1" data-drag-index="2">
        row two
      </div>
      <DragHandle id="f95" label="Pay by card" at={{ group: 'M1', index, count: 3 }} onDrop={onDrop} />
    </>,
  );
}

describe('DragHandle by keyboard', () => {
  it('says what it moves and has a 40 px target', () => {
    handle();
    const button = screen.getByRole('button', { name: 'Move Pay by card' });

    expect(getComputedStyle(button).width).toBe('40px');
    expect(getComputedStyle(button).height).toBe('40px');
  });

  it('picks up with Space, moves with ArrowDown and drops with Space at the next index', async () => {
    const user = userEvent.setup();
    const onDrop = vi.fn();
    handle(onDrop);
    screen.getByRole('button', { name: 'Move Pay by card' }).focus();
    await user.keyboard(' ');
    await user.keyboard('{ArrowDown}');
    await user.keyboard(' ');

    expect(onDrop).toHaveBeenCalledExactlyOnceWith('f95', { group: 'M1', index: 2 });
  });

  it('keeps the row inside its group', async () => {
    const user = userEvent.setup();
    const onDrop = vi.fn();
    handle(onDrop, 2);
    screen.getByRole('button', { name: 'Move Pay by card' }).focus();
    await user.keyboard(' {ArrowDown}{ArrowDown} ');

    expect(onDrop).not.toHaveBeenCalled();
  });

  it('puts the row back on Escape', async () => {
    const user = userEvent.setup();
    const onDrop = vi.fn();
    handle(onDrop);
    screen.getByRole('button', { name: 'Move Pay by card' }).focus();
    await user.keyboard(' {ArrowUp}{Escape}');
    await user.keyboard(' ');

    expect(onDrop).not.toHaveBeenCalled();
  });
});

describe('DragHandle by pointer on a phone', () => {
  mediaWidth(375);
  afterEach(() => vi.restoreAllMocks());

  it('drops on the row under the finger', () => {
    const onDrop = vi.fn();
    handle(onDrop);
    document.elementFromPoint = vi.fn(() => screen.getByText('row two'));
    const button = screen.getByRole('button', { name: 'Move Pay by card' });
    fireEvent.pointerDown(button, { pointerId: 1, pointerType: 'touch' });
    fireEvent.pointerUp(button, { pointerId: 1, pointerType: 'touch', clientX: 10, clientY: 90 });

    expect(onDrop).toHaveBeenCalledExactlyOnceWith('f95', { group: 'M1', index: 2 });
  });

  it('drops nothing when the finger lifts outside every group', () => {
    const onDrop = vi.fn();
    handle(onDrop);
    document.elementFromPoint = vi.fn(() => document.body);
    const button = screen.getByRole('button', { name: 'Move Pay by card' });
    fireEvent.pointerDown(button, { pointerId: 1 });
    fireEvent.pointerUp(button, { pointerId: 1 });

    expect(onDrop).not.toHaveBeenCalled();
  });
});
