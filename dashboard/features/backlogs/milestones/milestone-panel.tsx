'use client';

import type { ReactElement } from 'react';
import List from '@mui/material/List';
import { LeftPanel } from '../../../components/ui/panel/left-panel';
import { backlogPath } from '../../../lib/endpoints/backlog-path';
import { useViewUrl } from '../../../lib/view-url';
import { useSelectedBacklog, useSidePanel } from '../../shell';
import { useMilestoneWord } from '../head/use-milestone-word';
import { MilestoneRow } from './milestone-row';
import { milestonesByNumber, panelMilestones } from './milestone-words';

/** The selected backlog's milestones in one list; a row opens the backlog on that milestone, and '+ New' opens the Planner for it. */
export function MilestonePanel({ onPick }: { onPick?: () => void }): ReactElement {
  const { name, backlogs } = useSelectedBacklog();
  const { openPlanner } = useSidePanel();
  const { go } = useViewUrl();
  const entry = backlogs.find((item) => item.backlog === name) ?? null;
  const milestones = milestonesByNumber(entry);
  // The list holds milestones only: the word items highlights no row, as the page shows Backlog items then.
  const { pick } = useMilestoneWord(milestones, entry?.scope.activeMilestone ?? null, true);
  return (
    <LeftPanel title="Milestones" count={entry ? milestones.length : null} onNew={() => openPlanner()}>
      <List component="nav" aria-label="Milestones" disablePadding sx={{ px: 0.5, py: 0.5 }}>
        {panelMilestones(milestones).map((item) => (
          <MilestoneRow
            key={item.number}
            pick={item}
            backlog={entry?.backlog ?? ''}
            paused={entry?.scope.paused ?? false}
            selected={pick?.number === item.number}
            onPick={() => {
              go({ path: backlogPath(entry?.backlog ?? ''), words: { milestone: String(item.number) } });
              onPick?.();
            }}
          />
        ))}
      </List>
    </LeftPanel>
  );
}
