'use client';

import { type ReactElement, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import FormControl from '@mui/material/FormControl';
import FormControlLabel from '@mui/material/FormControlLabel';
import FormLabel from '@mui/material/FormLabel';
import Radio from '@mui/material/Radio';
import RadioGroup from '@mui/material/RadioGroup';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import type { RemoteEntry } from '@contract/api';
import type { MergeMode } from '@contract/backlog/backlog';
import { backlogPath } from '../../lib/endpoints/backlog-path';
import { createBacklog } from '../../lib/endpoints/backlog-endpoints';
import { listProjects } from '../../lib/endpoints/endpoints';
import { mergeNames } from '../../lib/format/names';
import { ProjectPicker, useRemoteList } from '../run';
import { ReadOnlyCheckbox } from './read-only-checkbox';

export function NewBacklogDialog({ open, onClose }: { open: boolean; onClose: () => void }): ReactElement {
  const router = useRouter();
  const client = useQueryClient();
  const [name, setName] = useState('');
  const [available, setAvailable] = useState<string[]>([]);
  const [picked, setPicked] = useState<string[]>([]);
  // The picked repositories whose box is ticked; an unpicked one drops its tick.
  const [readOnly, setReadOnly] = useState<string[]>([]);
  const { remote, error: remoteError, reload, refresh } = useRemoteList(open);
  const [mergeMode, setMergeMode] = useState<MergeMode>('green');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) {
      return;
    }
    listProjects()
      .then((body) => setAvailable(body.projects))
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'projects failed'));
  }, [open]);

  const choose = (names: string[]): void => {
    setPicked(names);
    setReadOnly((current) => current.filter((repository) => names.includes(repository)));
  };

  const tick = (repository: string, checked: boolean): void =>
    setReadOnly((current) =>
      checked ? mergeNames(current, [repository]) : current.filter((item) => item !== repository),
    );

  const created = (entry: RemoteEntry): void => {
    setAvailable((current) => mergeNames(current, [entry.name]));
    setPicked((current) => mergeNames(current, [entry.name]));
  };

  const create = (): void => {
    setBusy(true);
    setError(null);
    const sent = name.trim();
    createBacklog({ name: sent, repositories: picked, readOnly, mergeMode })
      // The new backlog is in the figures and the list before the page opens it, or the page would send it away.
      .then(() =>
        Promise.all([
          client.invalidateQueries({ queryKey: ['backlog-figures'] }),
          client.invalidateQueries({ queryKey: ['backlogs'] }),
        ]),
      )
      .then(() => {
        onClose();
        router.push(backlogPath(sent));
      })
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'backlog failed'))
      .finally(() => setBusy(false));
  };

  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="sm">
      <DialogTitle>New backlog</DialogTitle>
      <DialogContent sx={{ display: 'grid', gap: 2, '&&': { pt: 2.5 } }}>
        <TextField label="Name" value={name} onChange={(event) => setName(event.target.value)} />
        <ProjectPicker
          frozenProjects={false}
          projectOptions={available}
          pickedProjects={picked}
          onChange={choose}
          remote={remote}
          remoteError={remoteError}
          onRefresh={refresh}
          onRemoteLost={reload}
          onCreated={created}
          links="line"
        >
          <Box>
            {picked.map((repository) => (
              <Box
                key={repository}
                role="group"
                aria-label={repository}
                sx={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 1,
                  minHeight: 40,
                  borderBottom: '1px solid',
                  borderColor: 'divider',
                }}
              >
                <Typography sx={{ fontFamily: 'var(--font-mono)', fontSize: '0.8125rem' }}>{repository}</Typography>
                <ReadOnlyCheckbox
                  checked={readOnly.includes(repository)}
                  onChange={(checked) => tick(repository, checked)}
                />
              </Box>
            ))}
          </Box>
        </ProjectPicker>
        <FormControl>
          <FormLabel id="backlog-merge-mode">Merge mode</FormLabel>
          <RadioGroup
            row
            aria-labelledby="backlog-merge-mode"
            value={mergeMode}
            onChange={(event) => setMergeMode(event.target.value as MergeMode)}
            sx={{ flexWrap: 'nowrap' }}
          >
            <FormControlLabel
              value="green"
              control={<Radio />}
              label="merge on green"
              sx={{ mr: 1, whiteSpace: 'nowrap' }}
              slotProps={{ typography: { variant: 'body2' } }}
            />
            <FormControlLabel
              value="ok"
              control={<Radio />}
              label="wait for my OK"
              sx={{ mr: 0, whiteSpace: 'nowrap' }}
              slotProps={{ typography: { variant: 'body2' } }}
            />
          </RadioGroup>
        </FormControl>
        {error ? <Alert severity="error">{error}</Alert> : null}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="contained" onClick={create} disabled={busy || name.trim() === ''}>
          Create
        </Button>
      </DialogActions>
    </Dialog>
  );
}
