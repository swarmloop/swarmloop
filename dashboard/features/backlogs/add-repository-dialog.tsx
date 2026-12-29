'use client';

import { type ReactElement, useEffect, useState } from 'react';
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import Checkbox from '@mui/material/Checkbox';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import FormControlLabel from '@mui/material/FormControlLabel';
import type { RemoteEntry } from '@contract/api';
import type { BacklogView } from '@contract/backlog/backlog';
import type { BacklogItemsPart } from '@contract/backlog/chat';
import { addBacklogRepository } from '../../lib/endpoints/backlog-endpoints';
import { listProjects } from '../../lib/endpoints/endpoints';
import { mergeNames } from '../../lib/format/names';
import { ProjectPicker, useRemoteList } from '../run';

interface AddRepositoryDialogProps {
  open: boolean;
  view: BacklogView;
  onClose: () => void;
  onItems: (items: BacklogItemsPart) => void;
}

const TOUCH = { minHeight: { xs: 40, md: 'auto' } };

export function AddRepositoryDialog({ open, view, onClose, onItems }: AddRepositoryDialogProps): ReactElement {
  const [available, setAvailable] = useState<string[]>([]);
  const { remote, error: remoteError, reload, refresh } = useRemoteList(open);
  const [pick, setPick] = useState<string | null>(null);
  const [readOnly, setReadOnly] = useState(false);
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

  // The dialog stays mounted while closed, so the pick and the box are cleared on every close.
  const close = (): void => {
    setPick(null);
    setReadOnly(false);
    onClose();
  };

  const created = (entry: RemoteEntry): void => {
    setAvailable((current) => mergeNames(current, [entry.name]));
    setPick(entry.name);
  };

  const choose = (picked: string[]): void => setPick(picked[picked.length - 1] ?? null);

  const add = (): void => {
    if (busy || pick === null) {
      return;
    }
    setBusy(true);
    setError(null);
    addBacklogRepository(view.name, { repository: pick, readOnly })
      .then((answer) => {
        onItems(answer);
        close();
      })
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'repository failed'))
      .finally(() => setBusy(false));
  };

  return (
    <Dialog open={open} onClose={close} fullWidth maxWidth="sm">
      <DialogTitle>Add a repository</DialogTitle>
      <DialogContent sx={{ display: 'grid', gap: 2, '&&': { pt: 2.5 } }}>
        <ProjectPicker
          frozenProjects={false}
          projectOptions={available.filter((name) => !view.repositories.includes(name))}
          pickedProjects={pick === null ? [] : [pick]}
          onChange={choose}
          remote={remote}
          remoteError={remoteError}
          onRefresh={refresh}
          onRemoteLost={reload}
          onCreated={created}
        />
        <FormControlLabel
          sx={TOUCH}
          label="Read only"
          control={<Checkbox checked={readOnly} onChange={(event) => setReadOnly(event.target.checked)} />}
        />
        {error ? <Alert severity="error">{error}</Alert> : null}
      </DialogContent>
      <DialogActions>
        <Button onClick={close} sx={TOUCH}>
          Cancel
        </Button>
        <Button variant="contained" onClick={add} disabled={pick === null || busy} sx={TOUCH}>
          Add
        </Button>
      </DialogActions>
    </Dialog>
  );
}
