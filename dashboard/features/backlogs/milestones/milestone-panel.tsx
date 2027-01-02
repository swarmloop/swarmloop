'use client';

import type { ReactElement } from 'react';
import List from '@mui/material/List';
import type { BacklogFigures } from '@contract/backlog/figures';
import { LeftPanel } from '../../../components/ui/panel/left-panel';
import { backlogPath } from '../../../lib/endpoints/backlog-path';
import { useViewUrl } from '../../../lib/view-url';
import { backlogInPath, useSelectedBacklog } from '../../shell';
import { isOwner, useBacklog } from '../data/use-backlog';
import { shownWord, useMilestoneWord } from '../head/use-milestone-word';
import { MilestoneRow } from './milestone-row';
import { milestonesByNumber, panelMilestones } from './milestone-words';

/** The list of a backlog's milestones, with '+ New' for its owner only. */
function BacklogMilestones({
  entry,
  onPick,
  onNew,
}: {
  entry: BacklogFigures;
  onPick?: () => void;
  onNew?: (backlog: string) => void;
}): ReactElement {
  const { go, pathname } = useViewUrl();
  const milestones = milestonesByNumber(entry);
  // The list holds milestones only: the word items highlights no row, as the page shows Backlog items then.
  const { pick, items } = useMilestoneWord(milestones, entry.scope.activeMilestone);
  // On the backlog's own page the list reads what the page reads, so both share one read; elsewhere it reads no tasks.
  const { view, login } = useBacklog(entry.backlog, backlogInPath(pathname) !== null ? shownWord(items, pick) : null);
  return (
    <LeftPanel
      title="Milestones"
      count={milestones.length}
      onNew={onNew && view && isOwner(login, view) ? () => onNew(entry.backlog) : undefined}
    >
      <List component="nav" aria-label="Milestones" disablePadding sx={{ px: 0.5, py: 0.5 }}>
        {panelMilestones(milestones).map((item) => (
          <MilestoneRow
            key={item.number}
            pick={item}
            backlog={entry.backlog}
            paused={entry.scope.paused}
            selected={pick?.number === item.number}
            onPick={() => {
              go({ path: backlogPath(entry.backlog), words: { milestone: String(item.number) } });
              onPick?.();
            }}
          />
        ))}
      </List>
    </LeftPanel>
  );
}

/**
 * The selected backlog's milestones in one list; a row opens the backlog on that milestone and takes a dropped task.
 * The owner's '+ New' calls `onNew` with the backlog: its dialog belongs to the caller, outside a drawer that may remount.
 */
export function MilestonePanel({
  onPick,
  onNew,
}: {
  onPick?: () => void;
  onNew?: (backlog: string) => void;
}): ReactElement {
  const { name, backlogs } = useSelectedBacklog();
  const entry = backlogs.find((item) => item.backlog === name) ?? null;
  return entry ? (
    <BacklogMilestones entry={entry} onPick={onPick} onNew={onNew} />
  ) : (
    <LeftPanel title="Milestones" count={null}>
      <List component="nav" aria-label="Milestones" disablePadding sx={{ px: 0.5, py: 0.5 }} />
    </LeftPanel>
  );
}
