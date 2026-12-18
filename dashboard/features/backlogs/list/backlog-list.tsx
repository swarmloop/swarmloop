'use client';

import { type ReactElement, useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import List from '@mui/material/List';
import Typography from '@mui/material/Typography';
import type { BacklogFigures, BacklogGroup } from '@contract/backlog/figures';
import { NewBacklogDialog } from '../new-backlog-dialog';
import { useBacklogFigures } from '../use-backlog-figures';
import { BacklogRow } from './backlog-row';

const GROUPS: { group: BacklogGroup; title: string }[] = [
  { group: 'working', title: 'Working' },
  { group: 'not-started', title: 'Not started' },
  { group: 'done', title: 'Done' },
];

function Group({
  title,
  rows,
  selected,
  onPick,
}: {
  title: string;
  rows: BacklogFigures[];
  selected: string;
  onPick?: () => void;
}): ReactElement {
  return (
    <Box component="section" aria-label={title}>
      <Typography variant="overline" color="text.secondary" sx={{ px: 2, display: 'block' }}>
        {title} <span style={{ fontFamily: 'var(--font-mono)' }}>{rows.length}</span>
      </Typography>
      <List disablePadding>
        {rows.map((figures) => (
          <BacklogRow key={figures.backlog} figures={figures} selected={figures.backlog === selected} onPick={onPick} />
        ))}
      </List>
    </Box>
  );
}

/** The backlogs in three groups, one row each; the list is also the switch between them. */
export function BacklogList({ selected, onPick }: { selected: string; onPick?: () => void }): ReactElement {
  const { figures, error } = useBacklogFigures();
  const [creating, setCreating] = useState(false);
  const backlogs = figures?.backlogs ?? [];
  return (
    <Box component="nav" aria-label="Backlogs" sx={{ display: 'flex', flexDirection: 'column', minHeight: 0 }}>
      <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', px: 2, py: 1 }}>
        <Typography variant="subtitle1" component="h2" sx={{ fontWeight: 600 }}>
          Backlogs <span style={{ fontFamily: 'var(--font-mono)' }}>{backlogs.length}</span>
        </Typography>
        <Button variant="outlined" size="small" sx={{ borderRadius: 999 }} onClick={() => setCreating(true)}>
          + New
        </Button>
      </Box>
      <Box sx={{ overflowY: 'auto', flex: 1 }}>
        {GROUPS.map(({ group, title }) => {
          const rows = backlogs.filter((row) => row.group === group);
          return rows.length > 0 ? (
            <Group key={group} title={title} rows={rows} selected={selected} onPick={onPick} />
          ) : null;
        })}
      </Box>
      {error ? <Alert severity="error">{error}</Alert> : null}
      <NewBacklogDialog open={creating} onClose={() => setCreating(false)} />
    </Box>
  );
}
