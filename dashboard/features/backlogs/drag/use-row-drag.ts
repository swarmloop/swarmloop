import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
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

/** The place under a point: the nearest element that carries `data-drag-group` and `data-drag-index`, with its target. */
function placeAt(x: number, y: number): { element: HTMLElement; target: DragTarget } | null {
  const element = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-drag-group][data-drag-index]') ?? null;
  const index = Number(element?.dataset.dragIndex);
  return element === null || element.dataset.dragGroup === undefined || Number.isNaN(index)
    ? null
    : { element, target: { group: element.dataset.dragGroup, index } };
}

/** The place a held row would land on: any place but its own. */
function landingAt(x: number, y: number, at: DragTarget): { element: HTMLElement; target: DragTarget } | null {
  const place = placeAt(x, y);
  return place === null || (place.target.group === at.group && place.target.index === at.index) ? null : place;
}

/** Marks `element` as the place the held row would land on, and unmarks the one marked before. */
function mark(marked: { current: HTMLElement | null }, element: HTMLElement | null): void {
  if (marked.current !== element) {
    marked.current?.removeAttribute('data-drag-over');
    element?.setAttribute('data-drag-over', '');
    marked.current = element;
  }
}

/** Where the held row is: the pointer, and the place it is over, if any. Its rectangle is read when it is drawn, as the page may move. */
export interface HeldPointer {
  x: number;
  y: number;
  place: HTMLElement | null;
}

/** Drag by pointer (mouse and touch) and by keyboard, for the handle of one row. */
export function useRowDrag({ id, at, onDrop }: RowDragOptions): {
  /** The index the held row would drop at, null while nothing is held. */
  held: number | null;
  dragging: boolean;
  /** The pointer while a row is dragged by mouse or touch, else null. */
  pointer: HeldPointer | null;
  handlers: {
    onPointerDown: (event: PointerEvent<HTMLElement>) => void;
    onPointerMove: (event: PointerEvent<HTMLElement>) => void;
    onPointerUp: (event: PointerEvent<HTMLElement>) => void;
    onPointerCancel: () => void;
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
    onBlur: () => void;
  };
} {
  const [keys, setKeys] = useState<KeyboardDrag>(IDLE);
  const [dragging, setDragging] = useState(false);
  const [pointer, setPointer] = useState<HeldPointer | null>(null);
  const active = useRef(false);
  const marked = useRef<HTMLElement | null>(null);
  const { group, index } = at;
  const last = useRef({ x: 0, y: 0 });
  useEffect(() => () => mark(marked, null), []);
  // The page can replace the marked element under a still pointer (a list drawn again): the place is read again then.
  useEffect(() => {
    if (!dragging) return undefined;
    const observer = new MutationObserver(() => {
      const place = landingAt(last.current.x, last.current.y, { group, index });
      const element = place?.element ?? null;
      if (element === marked.current) return;
      mark(marked, element);
      setPointer({ ...last.current, place: element });
    });
    observer.observe(document.body, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [dragging, group, index]);
  const stop = (): void => {
    active.current = false;
    setDragging(false);
    setPointer(null);
    mark(marked, null);
  };
  return {
    held: keys.held ? keys.index : null,
    dragging,
    pointer,
    handlers: {
      onPointerDown: (event) => {
        active.current = true;
        last.current = { x: event.clientX, y: event.clientY };
        setDragging(true);
        setPointer({ x: event.clientX, y: event.clientY, place: null });
        event.currentTarget.setPointerCapture?.(event.pointerId);
      },
      onPointerMove: (event) => {
        if (!active.current) {
          return;
        }
        last.current = { x: event.clientX, y: event.clientY };
        const place = landingAt(event.clientX, event.clientY, at);
        mark(marked, place?.element ?? null);
        setPointer({ x: event.clientX, y: event.clientY, place: place?.element ?? null });
      },
      onPointerUp: (event) => {
        if (!active.current) {
          return;
        }
        stop();
        const place = landingAt(event.clientX, event.clientY, at);
        if (place !== null) {
          onDrop(id, place.target);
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
