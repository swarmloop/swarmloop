'use client';

import type { ReactElement, ReactNode } from 'react';
import KeyboardArrowDown from '@mui/icons-material/KeyboardArrowDown';
import Box from '@mui/material/Box';
import Select from '@mui/material/Select';

const SX = {
  minWidth: { xs: '100%', sm: 'auto' },
  flex: { xs: '1 1 100%', sm: '0 0 auto' },
  fontSize: 14,
  '& .MuiSelect-select': {
    minHeight: { xs: '40px !important', md: 'auto' },
    display: 'flex',
    alignItems: 'center',
  },
  '& .MuiSelect-icon': { fontSize: 18, color: 'text.secondary' },
} as const;

/** A compact outlined select whose closed face reads "<label> <chosen>"; the label is also its accessible name. */
export function FilterSelect({
  label,
  value,
  chosen,
  onChange,
  children,
}: {
  label: string;
  value: string;
  /** The words of the chosen option, shown after the label. */
  chosen: string;
  onChange: (value: string) => void;
  children: ReactNode;
}): ReactElement {
  return (
    <Select
      size="small"
      displayEmpty
      value={value}
      onChange={(event) => onChange(event.target.value)}
      inputProps={{ 'aria-label': label }}
      IconComponent={KeyboardArrowDown}
      renderValue={() => (
        // The select's face is a flex box, which drops the plain space: the gap keeps the two words apart.
        <Box component="span" data-testid="filter-face" sx={{ display: 'inline-flex', columnGap: 1 }}>
          <Box component="span" sx={{ color: 'text.secondary' }}>
            {label}
          </Box>{' '}
          <Box component="span" sx={{ color: 'text.primary' }}>
            {chosen}
          </Box>
        </Box>
      )}
      sx={SX}
    >
      {children}
    </Select>
  );
}
