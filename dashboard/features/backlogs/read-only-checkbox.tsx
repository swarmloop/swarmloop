'use client';

import type { ReactElement } from 'react';
import Checkbox from '@mui/material/Checkbox';
import FormControlLabel from '@mui/material/FormControlLabel';

/** The Read only box of a repository in the add and new backlog dialogs: off at first, a 14 px label, a 40 px row. */
export function ReadOnlyCheckbox({
  checked,
  onChange,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
}): ReactElement {
  return (
    <FormControlLabel
      sx={{ m: 0, minHeight: 40, '& .MuiFormControlLabel-label': { typography: 'body2' } }}
      label="Read only"
      control={<Checkbox size="small" checked={checked} onChange={(event) => onChange(event.target.checked)} />}
    />
  );
}
