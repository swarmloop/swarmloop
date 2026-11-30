'use client';

import { type ReactElement, useState } from 'react';
import AddIcon from '@mui/icons-material/Add';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Typography from '@mui/material/Typography';
import type { BacklogView } from '@contract/backlog/backlog';
import { pauseBacklog, runBacklog, unpauseBacklog } from '../../lib/endpoints/backlog-endpoints';
import { AddRepositoryDialog } from './add-repository-dialog';
import { RepositoryChip } from './repository-chip';

const MERGE_MODE_WORDS: Record<BacklogView['mergeMode'], string> = {
  green: 'Merges on green',
  ok: 'Waits for your OK',
};

interface BacklogHeaderProps {
  view: BacklogView;
  login: string | null;
  onView: (view: BacklogView) => void;
}

export function BacklogHeader({ view, login, onView }: BacklogHeaderProps): ReactElement {
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const owner = login !== null && login === view.owner;

  const send = (call: (name: string) => Promise<BacklogView>, failure: string): void => {
    setBusy(true);
    setError(null);
    call(view.name)
      .then(onView)
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : failure))
      .finally(() => setBusy(false));
  };

  const choose = (_event: unknown, value: 'running' | 'paused' | null): void => {
    if (value !== null) {
      send(value === 'paused' ? pauseBacklog : unpauseBacklog, 'pause failed');
    }
  };

  return (
    <Box
      component="section"
      aria-label="Backlog header"
      sx={{ minHeight: 56, display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1.5 }}
    >
      <Typography variant="h5" component="h1">
        {view.name}
      </Typography>
      <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 0.75 }}>
        {view.repositories.map((repository) => (
          <RepositoryChip key={repository} repository={repository} />
        ))}
        {owner ? (
          <Chip
            size="small"
            variant="outlined"
            clickable
            icon={<AddIcon />}
            aria-label="Add a repository"
            onClick={() => setAdding(true)}
          />
        ) : null}
      </Box>
      <Box sx={{ ml: 'auto', display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1.5 }}>
        <Typography variant="body2" color="text.secondary">
          {MERGE_MODE_WORDS[view.mergeMode]}
        </Typography>
        {login !== null ? (
          <ToggleButtonGroup
            exclusive
            size="small"
            aria-label="Backlog running or paused"
            value={view.paused ? 'paused' : 'running'}
            disabled={busy}
            onChange={choose}
          >
            <ToggleButton value="running" sx={{ textTransform: 'none' }}>
              Running
            </ToggleButton>
            <ToggleButton value="paused" sx={{ textTransform: 'none' }}>
              Paused
            </ToggleButton>
          </ToggleButtonGroup>
        ) : null}
        {owner ? (
          <Button size="small" variant="contained" disabled={busy} onClick={() => send(runBacklog, 'run failed')}>
            Run backlog
          </Button>
        ) : null}
      </Box>
      {error ? (
        <Alert severity="error" role="alert">
          {error}
        </Alert>
      ) : null}
      {owner ? (
        <AddRepositoryDialog open={adding} view={view} onClose={() => setAdding(false)} onView={onView} />
      ) : null}
    </Box>
  );
}
