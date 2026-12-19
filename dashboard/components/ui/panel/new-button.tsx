import type { ReactElement } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';

/** The small outlined pill at the top of a left panel that starts a new thing; with `blockedBy` it is off and the words say what to fix. */
export function NewButton({
  label = '+ New',
  onClick,
  blockedBy,
}: {
  label?: string;
  onClick: () => void;
  /** What a person must fix before it works; the button is disabled and shows this as its hover text. */
  blockedBy?: string;
}): ReactElement {
  return (
    <Box component="span" title={blockedBy} sx={{ flexShrink: 0 }}>
      <Button
        variant="outlined"
        size="small"
        sx={{ borderRadius: 999 }}
        onClick={onClick}
        disabled={blockedBy !== undefined}
      >
        {label}
      </Button>
    </Box>
  );
}
