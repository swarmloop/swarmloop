import type { ReactElement, ReactNode } from 'react';
import type { OverviewScope } from '@contract/api';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';

interface BacklogSwitchProps {
  scopes: OverviewScope[];
  selected: OverviewScope | null;
  onSelect: (name: string) => void;
  /** What is drawn after All backlogs. */
  children?: ReactNode;
}

function pillWords(scope: OverviewScope): string {
  if (scope.backlog === null) return 'All backlogs';
  return scope.activePercent === null ? scope.backlog : `${scope.backlog} ${scope.activePercent}%`;
}

/** One pill per backlog with its active milestone's percent, then All backlogs. */
export function BacklogSwitch({ scopes, selected, onSelect, children }: BacklogSwitchProps): ReactElement {
  return (
    <Box role="group" aria-label="Backlog" sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
      {scopes.map((scope) => (
        <Button
          key={scope.backlog ?? 'all'}
          size="small"
          variant={scope === selected ? 'contained' : 'outlined'}
          aria-pressed={scope === selected}
          onClick={() => onSelect(scope.backlog ?? 'all')}
          sx={{ borderRadius: 4, minHeight: { xs: 40, md: 'auto' }, overflowWrap: 'anywhere', textTransform: 'none' }}
        >
          {pillWords(scope)}
        </Button>
      ))}
      {children}
    </Box>
  );
}
