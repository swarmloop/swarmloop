import type { ReactElement } from 'react';
import Box from '@mui/material/Box';
import Link from '@mui/material/Link';
import type { NoteRow } from '../model/action-rows';

/** One note of the agent as a line of its own. A message recorded before events kept it whole holds only its first characters. */
export function NoteLine({ note }: { note: NoteRow }): ReactElement {
  return (
    <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 1, px: 1, py: 1, minWidth: 0 }}>
      <Box
        aria-hidden
        sx={{
          flexShrink: 0,
          ml: '32px',
          width: 28,
          height: 28,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          borderRadius: '50%',
          bgcolor: 'surface.selected',
          color: 'primary.main',
          fontSize: 11,
          fontWeight: 600,
        }}
      >
        AI
      </Box>
      <Box sx={{ pt: 0.25, minWidth: 0, overflowWrap: 'anywhere' }}>
        {note.text}
        {note.shortened ? (
          <>
            {'… '}
            <Link href="#exchanges">full exchange</Link>
          </>
        ) : null}
      </Box>
    </Box>
  );
}
