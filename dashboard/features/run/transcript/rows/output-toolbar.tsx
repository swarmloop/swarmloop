import type { ReactElement } from 'react';
import Box from '@mui/material/Box';
import FormControlLabel from '@mui/material/FormControlLabel';
import Switch from '@mui/material/Switch';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import { ContextDialog } from '../context-dialog';
import type { AgentRole } from '../cards/agent-card';
import { FILTER_LABELS, OUTPUT_FILTERS, type OutputFilter } from '../model/output-filters';
import type { AgentBubble } from '../model/model';

/** The filters with their counts, the Follow switch and 'Prompt and context'. */
export function OutputToolbar({
  filter,
  counts,
  onFilter,
  follow,
  onFollow,
  launch,
  role,
}: {
  filter: OutputFilter;
  counts: Record<OutputFilter, number>;
  onFilter: (filter: OutputFilter) => void;
  follow: boolean;
  onFollow: (follow: boolean) => void;
  /** The last launch of the agent, whose context 'Prompt and context' opens. */
  launch: AgentBubble | undefined;
  role: AgentRole | null;
}): ReactElement {
  return (
    <Box
      sx={{ mt: 2, display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 1 }}
    >
      <ToggleButtonGroup
        exclusive
        size="small"
        aria-label="Filter the output"
        value={filter}
        onChange={(_event, next: OutputFilter | null) => next && onFilter(next)}
      >
        {OUTPUT_FILTERS.map((name) => (
          <ToggleButton key={name} value={name} sx={{ textTransform: 'none', gap: 0.75 }}>
            {FILTER_LABELS[name]}
            <Box component="span" sx={{ color: 'text.secondary', fontFamily: 'var(--font-mono)' }}>
              {counts[name]}
            </Box>
          </ToggleButton>
        ))}
      </ToggleButtonGroup>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 2 }}>
        <FormControlLabel
          label="Follow"
          control={<Switch size="small" checked={follow} onChange={(_event, next) => onFollow(next)} />}
        />
        <ContextDialog bubble={launch} role={role} />
      </Box>
    </Box>
  );
}
