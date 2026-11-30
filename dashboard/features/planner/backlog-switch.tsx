'use client';

import type { ReactElement } from 'react';
import MenuItem from '@mui/material/MenuItem';
import TextField from '@mui/material/TextField';
import { useSidePanel } from '../shell';
import { rememberBacklog } from './use-planner-dot';

/** Chooses which backlog's planner the panel talks to; shown only when there are several. Choosing one drops the task chip. */
export function BacklogSwitch({ names, selected }: { names: string[]; selected: string }): ReactElement | null {
  const { openPlanner } = useSidePanel();
  if (names.length < 2) {
    return null;
  }
  return (
    <TextField
      select
      size="small"
      label="Backlog"
      value={selected}
      onChange={(event) => {
        rememberBacklog(event.target.value);
        openPlanner({ backlog: event.target.value, about: null });
      }}
      sx={{ minWidth: 160 }}
    >
      {names.map((name) => (
        <MenuItem key={name} value={name}>
          {name}
        </MenuItem>
      ))}
    </TextField>
  );
}
