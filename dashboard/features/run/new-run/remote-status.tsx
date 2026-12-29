import type { ReactElement } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import type { RemoteListView } from '@contract/api';

/**
 * What the remote list is doing: loading, why it could not be loaded, or that it is empty. The Refresh button is
 * always there: it lists the code host now, for a repository the stored list does not have yet.
 */
export function RemoteStatus({
  remote,
  error,
  onRefresh,
  align = 'start',
}: {
  remote: RemoteListView | null;
  /** The message of a failed read; the list's own error is shown when there is none. */
  error: string | null;
  onRefresh?: () => void;
  /** Where the Refresh button and the messages stand: at the start or at the end of the line. */
  align?: 'start' | 'end';
}): ReactElement {
  const shown = error ?? remote?.error ?? null;
  const empty = remote !== null && remote.repositories.length === 0 && !remote.reason && !remote.loading;
  return (
    <Box
      sx={{ display: 'flex', flexDirection: 'column', alignItems: align === 'end' ? 'flex-end' : 'flex-start', gap: 1 }}
    >
      {shown !== null ? (
        <Alert severity="error" sx={{ alignSelf: 'stretch' }}>
          Repositories could not be loaded: {shown}
        </Alert>
      ) : remote?.loading ? (
        <Typography variant="body2" color="text.secondary">
          Loading repositories…
        </Typography>
      ) : empty ? (
        <Typography variant="body2" color="text.secondary">
          No repositories are listed yet. Refresh lists them from the code host.
        </Typography>
      ) : null}
      <Button size="small" onClick={onRefresh} sx={{ minHeight: { xs: 40, md: 'auto' } }}>
        Refresh
      </Button>
    </Box>
  );
}
