import { useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { IDLE, keyboardDrag, type KeyboardDrag } from './keyboard-drag';

/** A place in a table: the group a row sits in and its index there. */
export interface DragTarget {
  group: string;
  index: number;
}

export interface RowDragOptions {
  id: string;
  /** The row's own place; `count` is the size of its group. */
  at: DragTarget & { count: number };
  onDrop: (id: string, target: DragTarget) => void;
}

/** The place under a point: the nearest element that carries `data-drag-group` and `data-drag-index`. */
function targetAt(x: number, y: number): DragTarget | null {
  const row = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-drag-group][data-drag-index]');
  const index = Number(row?.dataset.dragIndex);
  return row?.dataset.dragGroup === undefined || Number.isNaN(index) ? null : { group: row.dataset.dragGroup, index };
}

/** Drag by pointer (mouse and touch) and by keyboard, for the handle of one row. */
export function useRowDrag({ id, at, onDrop }: RowDragOptions): {
  /** The index the held row would drop at, null while nothing is held. */
  held: number | null;
  dragging: boolean;
  handlers: {
    onPointerDown: (event: PointerEvent<HTMLElement>) => void;
    onPointerUp: (event: PointerEvent<HTMLElement>) => void;
    onPointerCancel: () => void;
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
    onBlur: () => void;
  };
} {
  const [keys, setKeys] = useState<KeyboardDrag>(IDLE);
  const [dragging, setDragging] = useState(false);
  const active = useRef(false);
  const stop = (): void => {
    active.current = false;
    setDragging(false);
  };
  return {
    held: keys.held ? keys.index : null,
    dragging,
    handlers: {
      onPointerDown: (event) => {
        active.current = true;
        setDragging(true);
        event.currentTarget.setPointerCapture?.(event.pointerId);
      },
      onPointerUp: (event) => {
        if (!active.current) {
          return;
        }
        stop();
        const target = targetAt(event.clientX, event.clientY);
        if (target !== null && (target.group !== at.group || target.index !== at.index)) {
          onDrop(id, target);
        }
      },
      onPointerCancel: stop,
      onKeyDown: (event) => {
        const step = keyboardDrag(keys, event.key, at);
        if (step === null) {
          return;
        }
        event.preventDefault();
        setKeys(step.drag);
        if (step.dropAt !== null) {
          onDrop(id, { group: at.group, index: step.dropAt });
        }
      },
      onBlur: () => setKeys(IDLE),
    },
  };
}
