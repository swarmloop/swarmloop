import type { ElementType, ReactElement, ReactNode } from 'react';
import Paper from '@mui/material/Paper';
import type { Theme } from '@mui/material/styles';
import type { SystemStyleObject } from '@mui/system';

interface FigureCardProps {
  /** The element the card is: a list item, a section or a plain block. */
  component?: ElementType;
  /** No padding and clipped corners, for a table or a list that runs edge to edge. */
  flush?: boolean;
  role?: string;
  'aria-label'?: string;
  'aria-busy'?: boolean;
  sx?: SystemStyleObject<Theme>;
  children: ReactNode;
}

/** The one card of the dashboard: a paper surface with a 1 px divider border and the theme radius, no shadow. */
export function FigureCard({ component = 'div', flush = false, sx, children, ...aria }: FigureCardProps): ReactElement {
  return (
    <Paper
      component={component}
      elevation={0}
      {...aria}
      sx={{
        bgcolor: 'background.paper',
        border: 1,
        borderColor: 'divider',
        minWidth: 0,
        ...(flush ? { overflow: 'hidden' } : { p: 3 }),
        ...sx,
      }}
    >
      {children}
    </Paper>
  );
}
