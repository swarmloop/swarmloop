import type { ReactElement } from 'react';
import MenuItem from '@mui/material/MenuItem';
import TextField from '@mui/material/TextField';
import type { BacklogView } from '@contract/backlog/backlog';

const NONE = 'none';

/** The milestone of a task: one of `milestones`, or none for the backlog items. */
export function MilestoneSelect({
  milestones,
  value,
  onChange,
}: {
  milestones: BacklogView['milestones'];
  value: number | null;
  onChange: (milestone: number | null) => void;
}): ReactElement {
  return (
    <TextField
      select
      label="Milestone"
      size="small"
      value={value === null ? NONE : String(value)}
      onChange={(event) => onChange(event.target.value === NONE ? null : Number(event.target.value))}
    >
      <MenuItem value={NONE}>Backlog items</MenuItem>
      {milestones.map((item) => (
        <MenuItem key={item.number} value={String(item.number)}>
          {`M${item.number} · ${item.title}`}
        </MenuItem>
      ))}
    </TextField>
  );
}
