import type { ReactElement } from 'react';
import IconButton from '@mui/material/IconButton';
import DragIndicatorIcon from '@mui/icons-material/DragIndicator';
import { useRowDrag, type RowDragOptions } from './use-row-drag';

/** The handle that moves one row: by mouse, by touch and by keyboard (Space, arrows, Space; Escape cancels). */
export function DragHandle({ label, ...drag }: RowDragOptions & { label: string }): ReactElement {
  const { held, dragging, handlers } = useRowDrag(drag);
  return (
    <IconButton
      aria-label={`Move ${label}`}
      aria-pressed={held !== null}
      size="small"
      {...handlers}
      sx={{
        width: 40,
        height: 40,
        touchAction: 'none',
        cursor: dragging ? 'grabbing' : 'grab',
        color: held !== null || dragging ? 'primary.main' : 'text.secondary',
      }}
    >
      <DragIndicatorIcon fontSize="small" />
    </IconButton>
  );
}
