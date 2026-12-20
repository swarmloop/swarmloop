import { type ReactElement, useState } from 'react';
import DescriptionOutlined from '@mui/icons-material/DescriptionOutlined';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Typography from '@mui/material/Typography';
import { contextText, launchLine, type AgentRole } from './cards/agent-card';
import type { AgentBubble } from './model/model';

/** 'Prompt and context': a button that opens what the last launch of the agent started with. Nothing when no context was recorded. */
export function ContextDialog({
  bubble,
  role,
}: {
  bubble: AgentBubble | undefined;
  role: AgentRole | null;
}): ReactElement | null {
  const [open, setOpen] = useState(false);
  if (!bubble?.context) {
    return null;
  }
  return (
    <>
      <Button
        size="small"
        variant="outlined"
        color="inherit"
        startIcon={<DescriptionOutlined />}
        onClick={() => setOpen(true)}
      >
        Prompt and context
      </Button>
      <Dialog open={open} onClose={() => setOpen(false)} aria-labelledby="context-title" fullWidth maxWidth="sm">
        <DialogTitle id="context-title">Prompt and context</DialogTitle>
        <DialogContent>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
            {launchLine(bubble, role)}
          </Typography>
          <Typography variant="body2">{contextText(bubble.context)}</Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setOpen(false)}>Close</Button>
        </DialogActions>
      </Dialog>
    </>
  );
}
