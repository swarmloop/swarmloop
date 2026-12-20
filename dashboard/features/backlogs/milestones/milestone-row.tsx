import type { ReactElement } from 'react';
import type { Route } from 'next';
import Box from '@mui/material/Box';
import type { OverviewMilestonePick } from '@contract/api';
import { backlogPath } from '../../../lib/endpoints/backlog-path';
import { ListRow } from '../../../components/ui/panel/list-row';
import type { Segment } from '../../../components/ui/progress/segments';
import { RunStateIcon } from '../../../components/ui/status/state-icon';
import { activeWords, mergedOfTotal, milestoneState, milestoneTitle } from './milestone-words';

function activeBar(pick: OverviewMilestonePick): { segments: Segment[]; label: string } {
  const { merged, running, waiting } = pick.block.tasks;
  return {
    label: `Milestone ${pick.number}`,
    segments: [
      { key: 'merged', value: merged, color: 'success.main', label: 'merged' },
      { key: 'running', value: running, color: 'var(--chart-active)', label: 'running' },
      { key: 'waiting', value: waiting, color: 'action.disabled', label: 'waiting' },
    ],
  };
}

function Caption({ pick }: { pick: OverviewMilestonePick }): ReactElement {
  if (pick.status === 'active') {
    const { money, left } = activeWords(pick);
    return (
      <>
        <Box component="span" sx={{ color: 'secondary.main', fontFamily: 'var(--font-mono)' }}>
          {money}
        </Box>
        {` · ${left}`}
      </>
    );
  }
  return <>{pick.status === 'accepted' ? 'done' : 'not started'}</>;
}

/** One milestone of the panel: its status icon, `M<n> · <title>`, merged of total, and for the active one its money, time left and bar. */
export function MilestoneRow({
  pick,
  backlog,
  selected,
  onPick,
}: {
  pick: OverviewMilestonePick;
  /** The backlog the milestone is in: the row opens its page on this milestone. */
  backlog: string;
  selected: boolean;
  /** A plain click: the panel writes the milestone word, so every other word of the page stays. */
  onPick: () => void;
}): ReactElement {
  return (
    <ListRow
      icon={<RunStateIcon view={milestoneState(pick.status)} size={20} />}
      title={milestoneTitle(pick)}
      figure={mergedOfTotal(pick)}
      caption={<Caption pick={pick} />}
      bar={pick.status === 'active' ? activeBar(pick) : undefined}
      selected={selected}
      href={`${backlogPath(backlog)}?milestone=${pick.number}` as Route}
      onClick={onPick}
    />
  );
}
