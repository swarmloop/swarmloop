import type { ReactElement } from 'react';
import Box from '@mui/material/Box';
import Tab from '@mui/material/Tab';
import Tabs from '@mui/material/Tabs';
import type { FlowView } from '@contract/api';
import type { RunTab } from '../../../../../lib/view-paths';
import { openQuestionCount } from './opening';

/** The tab's own count as a small chip in the mono font, one style for every tab that counts. */
function Counted({ word, count }: { word: string; count: string | null }): ReactElement {
  return (
    <Box component="span" sx={{ display: 'inline-flex', gap: 1, alignItems: 'center' }}>
      {word}
      {count ? (
        <Box
          component="span"
          data-count-chip=""
          sx={{
            fontFamily: 'var(--font-mono)',
            fontSize: 11,
            lineHeight: 1.6,
            px: 0.75,
            borderRadius: 1,
            bgcolor: 'surface.selected',
            color: 'text.secondary',
          }}
        >
          {count}
        </Box>
      ) : null}
    </Box>
  );
}

const tabSx = {
  textTransform: 'none',
  fontSize: 14,
  fontWeight: 400,
  color: 'text.secondary',
  '&.Mui-selected': { color: 'text.primary', fontWeight: 500 },
  minHeight: 40,
  minWidth: 0,
  px: 0,
  mr: 3,
} as const;

/** `merged/all` of the subtasks. */
function mergedOfAll(tasks: NonNullable<FlowView['tasks']>): string {
  return `${tasks.filter((task) => task.status === 'merged').length}/${tasks.length}`;
}

/** The tab row of the step panel: Subtasks first and only for a run with subtasks, Status, Output, Planner and Brief & plan. */
export function TabBar({
  flow,
  tab,
  outputCount,
  onTab,
}: {
  flow: FlowView;
  tab: RunTab;
  /** How many events the step's Output holds; null while the step is not read. */
  outputCount: number | null;
  onTab: (tab: RunTab) => void;
}): ReactElement {
  const questions = openQuestionCount(flow.items);
  return (
    <Tabs
      value={tab}
      onChange={(_event, next: RunTab) => onTab(next)}
      variant="scrollable"
      scrollButtons="auto"
      aria-label="Step panel"
      slotProps={{ indicator: { sx: { height: 2 } } }}
      sx={{ borderBottom: 1, borderColor: 'divider', mt: 1 }}
    >
      {flow.tasks?.length ? (
        <Tab sx={tabSx} value="subtasks" label={<Counted word="Subtasks" count={mergedOfAll(flow.tasks)} />} />
      ) : null}
      <Tab sx={tabSx} value="status" label="Status" />
      <Tab
        sx={tabSx}
        value="output"
        label={<Counted word="Output" count={outputCount ? String(outputCount) : null} />}
      />
      <Tab
        sx={tabSx}
        value="planner"
        label={<Counted word="Planner" count={questions > 0 ? String(questions) : null} />}
      />
      <Tab sx={tabSx} value="brief" label="Brief & plan" />
    </Tabs>
  );
}
