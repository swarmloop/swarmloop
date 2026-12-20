'use client';

import type { ReactElement } from 'react';
import Box from '@mui/material/Box';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Typography from '@mui/material/Typography';
import type { FlowView } from '@contract/api';
import type { RunBriefView } from '@contract/views/run-brief';
import { useViewUrl } from '../../lib/view-url';
import { TabBody, TabSkeleton } from '../run';
import { BriefPart, TaskChip } from './given-part';
import { DecisionsPart } from './decisions-part';
import { partWords, readPart, type BriefPartName } from './part-url';
import { PlanPart } from './plan-part';
import { useBriefView } from './use-brief-view';

const LINES: Record<BriefPartName, string> = {
  brief: 'what the run was given',
  plan: 'what the planner made of it from the brief',
  decisions: 'what the plan and the subtasks agreed on, for the other subtasks and the review',
};

function Count({ value }: { value: number }): ReactElement {
  return (
    <Box component="span" sx={{ ml: 0.75, fontFamily: 'var(--font-mono)', fontSize: 11, opacity: 0.7 }}>
      {value}
    </Box>
  );
}

/** The small control that picks a part, quieter than the tab row. */
function PartControl({
  part,
  view,
  isEpic,
  onPart,
}: {
  part: BriefPartName;
  view: RunBriefView | null;
  isEpic: boolean;
  onPart: (part: BriefPartName) => void;
}): ReactElement {
  const items = view?.requirements?.plan?.items.length;
  const item = { px: 1.25, py: 0.25, minHeight: { xs: 40, md: 28 }, textTransform: 'none', fontSize: 13 } as const;
  return (
    <ToggleButtonGroup
      size="small"
      exclusive
      value={part}
      aria-label="Part of the brief and plan"
      onChange={(_event, next: BriefPartName | null) => next && onPart(next)}
    >
      <ToggleButton value="brief" sx={item}>
        Brief
      </ToggleButton>
      <ToggleButton value="plan" sx={item}>
        Plan
        {items === undefined ? null : <Count value={items} />}
      </ToggleButton>
      {isEpic ? (
        <ToggleButton value="decisions" sx={item}>
          Decisions
          {view ? <Count value={view.decisions.length} /> : null}
        </ToggleButton>
      ) : null}
    </ToggleButtonGroup>
  );
}

/** The body of the Brief & plan tab: the brief read when the tab opens and kept current, and its parts one at a time. */
export function PartsTab({ flow }: { flow: FlowView }): ReactElement {
  const { view, loading, error, retry, reload } = useBriefView(flow.key);
  const { words, go } = useViewUrl();
  const isEpic = (flow.tasks?.length ?? 0) > 0;
  const part = readPart(words, isEpic);
  return (
    <TabBody
      loading={loading}
      error={error}
      retry={retry}
      skeleton={<TabSkeleton label="Loading the brief and plan" />}
    >
      {view ? (
        <Box sx={{ minWidth: 0 }}>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, flexWrap: 'wrap', px: 2, pt: 2 }}>
            <PartControl part={part} view={view} isEpic={isEpic} onPart={(next) => go({ words: partWords(next) })} />
            <Typography variant="body2" color="text.secondary" sx={{ flex: 1, minWidth: 0 }}>
              {LINES[part]}
            </Typography>
            {view.brief.task ? <TaskChip task={view.brief.task} /> : null}
          </Box>
          {part === 'brief' ? <BriefPart runKey={flow.key} view={view} reload={reload} /> : null}
          {part === 'plan' ? <PlanPart requirements={view.requirements} revision={view.planRevision} /> : null}
          {part === 'decisions' ? <DecisionsPart decisions={view.decisions} tasks={flow.tasks ?? []} /> : null}
        </Box>
      ) : null}
    </TabBody>
  );
}
