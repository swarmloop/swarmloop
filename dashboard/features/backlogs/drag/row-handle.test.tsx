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

describe('DragHandle showing the drag', () => {
  afterEach(() => vi.restoreAllMocks());

  const pressed = (pointerType: string) => {
    handle();
    const row = screen.getByText('row two');
    const button = screen.getByRole('button', { name: 'Move Pay by card' });
    fireEvent.pointerDown(button, { pointerId: 1, pointerType, clientX: 5, clientY: 5 });
    return { row, button };
  };

  it.each(['mouse', 'touch'])(
    'holds the title and follows a %s pointer, in the window and with no transition',
    (type) => {
      const { button } = pressed(type);
      document.elementFromPoint = vi.fn(() => document.body);
      // jsdom has no PointerEvent: a mouse event of the same name carries the coordinates.
      fireEvent(button, new MouseEvent('pointermove', { bubbles: true, clientX: 300, clientY: 400 }));

      const held = screen.getByTestId('held-title');
      expect(held).toHaveTextContent('Pay by card');
      expect(held).toHaveStyle({ position: 'fixed', pointerEvents: 'none' });
      expect(getComputedStyle(held).transition).toBe('');
      // jsdom measures no size: the title sits a gap above the pointer, centred on it.
      expect(held).toHaveStyle({ left: '300px', top: '384px' });
    },
  );

  it.each(['mouse', 'touch'])('marks the place under a %s pointer, and unmarks it on leaving and on drop', (type) => {
    const { row, button } = pressed(type);
    document.elementFromPoint = vi.fn(() => row);
    fireEvent.pointerMove(button, { pointerId: 1, clientX: 10, clientY: 90 });
    expect(row).toHaveAttribute('data-drag-over');

    document.elementFromPoint = vi.fn(() => document.body);
    fireEvent.pointerMove(button, { pointerId: 1, clientX: 500, clientY: 90 });
    expect(row).not.toHaveAttribute('data-drag-over');

    document.elementFromPoint = vi.fn(() => row);
    fireEvent.pointerMove(button, { pointerId: 1, clientX: 10, clientY: 90 });
    fireEvent.pointerUp(button, { pointerId: 1, clientX: 10, clientY: 90 });
    expect(row).not.toHaveAttribute('data-drag-over');
    expect(screen.queryByTestId('held-title')).not.toBeInTheDocument();
  });

  it('marks neither its own place nor an element with no drag attributes', () => {
    const { button } = pressed('mouse');
    const own = document.createElement('div');
    own.dataset.dragGroup = 'M1';
    own.dataset.dragIndex = '1';
    document.body.append(own);
    document.elementFromPoint = vi.fn(() => own);
    fireEvent.pointerMove(button, { pointerId: 1, clientX: 10, clientY: 10 });
    expect(own).not.toHaveAttribute('data-drag-over');

    document.elementFromPoint = vi.fn(() => document.body);
    fireEvent.pointerMove(button, { pointerId: 1, clientX: 10, clientY: 10 });
    expect(document.body).not.toHaveAttribute('data-drag-over');
    own.remove();
  });

  it('marks the place again and keeps the title by the pointer when the marked row is replaced under a still pointer', async () => {
    const { button } = pressed('mouse');
    const place = document.createElement('div');
    place.dataset.dragGroup = 'M2';
    place.dataset.dragIndex = '0';
    document.body.append(place);
    document.elementFromPoint = vi.fn(() => place);
    fireEvent(button, new MouseEvent('pointermove', { bubbles: true, clientX: 300, clientY: 400 }));
    expect(place).toHaveAttribute('data-drag-over');

    // The list is drawn again: a new element takes the place, and no pointer event follows.
    const fresh = document.createElement('div');
    fresh.dataset.dragGroup = 'M2';
    fresh.dataset.dragIndex = '0';
    fresh.getBoundingClientRect = () =>
      ({ left: 0, top: 300, right: 100, bottom: 340, width: 100, height: 40 }) as DOMRect;
    document.elementFromPoint = vi.fn(() => fresh);
    place.replaceWith(fresh);

    await vi.waitFor(() => expect(fresh).toHaveAttribute('data-drag-over'));
    // The title now sits a gap above the new place, which is higher than the pointer.
    expect(screen.getByTestId('held-title')).toHaveStyle({ left: '300px', top: '284px' });
    fresh.remove();
  });
});
