import type { ReactElement, ReactNode } from 'react';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { NewButton } from './new-button';

/** The left panel: a title with its count and '+ New' when given, the list, and an optional footer; one fill, surface.panel. */
export function LeftPanel({
  title,
  count,
  onNew,
  newBlockedBy,
  children,
  footer,
}: {
  title: string;
  /** The count after the title; null while it is not known. */
  count: number | null;
  onNew?: () => void;
  /** What a person must fix before '+ New' works; it is off with these words as its hover text. */
  newBlockedBy?: string;
  children: ReactNode;
  footer?: ReactNode;
}): ReactElement {
  return (
    <Box sx={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', bgcolor: 'surface.panel' }}>
      <Box sx={{ flex: 1, minHeight: 0, overflow: 'auto' }}>
        <Box sx={{ px: 2, pt: 2, pb: 0.5, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <Typography variant="subtitle2" component="h2" sx={{ fontWeight: 600 }}>
            {title}
            {count === null ? null : (
              <>
                {' '}
                <Box component="span" sx={{ fontFamily: 'var(--font-mono)', fontWeight: 400, color: 'text.secondary' }}>
                  {count}
                </Box>
              </>
            )}
          </Typography>
          {onNew ? <NewButton onClick={onNew} blockedBy={newBlockedBy} /> : null}
        </Box>
        {children}
      </Box>
      {footer ? (
        <Box sx={{ px: 2, py: 1.5, display: 'flex', gap: 2, borderTop: 1, borderColor: 'divider' }}>{footer}</Box>
      ) : null}
    </Box>
  );
}
