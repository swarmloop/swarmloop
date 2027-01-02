'use client';

import { type ReactElement, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import TextField from '@mui/material/TextField';
import { addBacklogMilestone } from '../../../lib/endpoints/backlog-endpoints';
import { backlogPath } from '../../../lib/endpoints/backlog-path';
import { useViewUrl } from '../../../lib/view-url';

/** The dialog that makes a milestone of a backlog from a title and a goal, which may be empty; the page then shows it. */
export function NewMilestoneDialog({
  backlog,
  onClose,
  onMade,
}: {
  backlog: string;
  onClose: () => void;
  /** Called once the milestone is made and shown. */
  onMade: () => void;
}): ReactElement {
  const client = useQueryClient();
  const { go } = useViewUrl();
  const [title, setTitle] = useState('');
  const [goal, setGoal] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const create = (): void => {
    setBusy(true);
    setError(null);
    addBacklogMilestone(backlog, { title: title.trim(), goal: goal.trim() })
      // The new milestone is in the figures before the page opens it, or the word would fall back.
      .then(async (part) => {
        await client.invalidateQueries({ queryKey: ['backlog-figures'] });
        const made = Math.max(...part.milestones.changed.map(({ number }) => number));
        go({ path: backlogPath(backlog), words: { milestone: String(made) } });
        onClose();
        onMade();
      })
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'milestone failed'))
      .finally(() => setBusy(false));
  };

  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="sm">
      <DialogTitle>New milestone</DialogTitle>
      <DialogContent sx={{ display: 'grid', gap: 2, '&&': { pt: 2.5 } }}>
        <TextField label="Title" value={title} onChange={(event) => setTitle(event.target.value)} multiline autoFocus />
        <TextField label="Goal" value={goal} onChange={(event) => setGoal(event.target.value)} multiline minRows={3} />
        {error ? <Alert severity="error">{error}</Alert> : null}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="contained" onClick={create} disabled={busy || title.trim() === ''}>
          Create
        </Button>
      </DialogActions>
    </Dialog>
  );
}
