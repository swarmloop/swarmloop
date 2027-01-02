import { type ReactElement, useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Portal from '@mui/material/Portal';
import { heldTitlePosition } from './held-title-position';
import type { HeldPointer } from './use-row-drag';

/** The title of the task a mouse or touch drag holds: it follows the pointer above the place it would land on, with no animation. */
export function HeldTitle({ title, pointer }: { title: string; pointer: HeldPointer }): ReactElement {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const box = ref.current?.getBoundingClientRect();
    if (box && (box.width !== size.width || box.height !== size.height)) {
      setSize({ width: box.width, height: box.height });
    }
  }, [pointer, size]);
  // The page can scroll or reflow with no pointer move, so the place is measured again then.
  const [, measureAgain] = useReducer((count: number) => count + 1, 0);
  useEffect(() => {
    window.addEventListener('scroll', measureAgain, true);
    window.addEventListener('resize', measureAgain);
    return () => {
      window.removeEventListener('scroll', measureAgain, true);
      window.removeEventListener('resize', measureAgain);
    };
  }, []);
  const { left, top } = heldTitlePosition(
    pointer,
    pointer.place?.isConnected ? pointer.place.getBoundingClientRect() : null,
    size,
    {
      width: window.innerWidth,
      height: window.innerHeight,
    },
  );
  return (
    <Portal>
      <Box
        ref={ref}
        data-testid="held-title"
        // Inline, as the place changes with every move; `sx` would read a number of `left` and `top` as spacing units.
        style={{ left, top }}
        sx={{
          position: 'fixed',
          zIndex: 'tooltip',
          pointerEvents: 'none',
          width: 'max-content',
          maxWidth: 'min(320px, calc(100vw - 16px))',
          px: 1.5,
          py: 1,
          border: 1,
          borderColor: 'primary.main',
          borderRadius: 1,
          bgcolor: 'background.paper',
          color: 'text.primary',
          fontSize: '0.875rem',
          overflowWrap: 'anywhere',
        }}
      >
        {title}
      </Box>
    </Portal>
  );
}
