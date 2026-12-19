import type { ReactElement } from 'react';
import Button from '@mui/material/Button';

/** The small outlined pill at the top of a left panel that starts a new thing. */
export function NewButton({ label = '+ New', onClick }: { label?: string; onClick: () => void }): ReactElement {
  return (
    <Button variant="outlined" size="small" sx={{ borderRadius: 999, flexShrink: 0 }} onClick={onClick}>
      {label}
    </Button>
  );
}
