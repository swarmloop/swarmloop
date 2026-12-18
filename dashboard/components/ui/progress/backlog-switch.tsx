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

function Pill({ scope, pressed, onSelect }: { scope: OverviewScope; pressed: boolean; onSelect: () => void }) {
  const name = scope.backlog ?? 'All backlogs';
  return (
    <Button
      size="small"
      variant="outlined"
      aria-pressed={pressed}
      onClick={onSelect}
      sx={{
        borderRadius: 4,
        px: 2,
        py: 0.75,
        minHeight: { xs: 40, md: 'auto' },
        overflowWrap: 'anywhere',
        textTransform: 'none',
        fontSize: '0.875rem',
        fontWeight: 400,
        borderColor: 'divider',
        color: pressed ? 'text.primary' : 'text.secondary',
        bgcolor: pressed ? 'divider' : 'transparent',
        '&:hover': { borderColor: 'divider', bgcolor: pressed ? 'divider' : 'action.hover' },
      }}
    >
      <span>{name}</span>
      {scope.backlog !== null && scope.activePercent !== null ? (
        <>
          {' '}
          <Box component="span" sx={{ color: 'primary.main', ml: 0.5 }}>{`${scope.activePercent}%`}</Box>
        </>
      ) : null}
    </Button>
  );
}

/** One pill per backlog with its active milestone's percent, then All backlogs. */
export function BacklogSwitch({ scopes, selected, onSelect, children }: BacklogSwitchProps): ReactElement {
  return (
    <Box role="group" aria-label="Backlog" sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
      {scopes.map((scope) => (
        <Pill
          key={scope.backlog ?? 'all'}
          scope={scope}
          pressed={scope === selected}
          onSelect={() => onSelect(scope.backlog ?? 'all')}
        />
      ))}
      {children}
    </Box>
  );
}
