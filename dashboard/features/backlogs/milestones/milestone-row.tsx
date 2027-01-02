import type { ReactElement } from 'react';
import type { Route } from 'next';
import Box from '@mui/material/Box';
import type { OverviewMilestonePick } from '@contract/api';
import { backlogPath } from '../../../lib/endpoints/backlog-path';
import { ListRow } from '../../../components/ui/panel/list-row';
import type { Segment } from '../../../components/ui/progress/segments';
import { milestoneStatus } from '../../../components/ui/milestone/status';
import { RunStateIcon } from '../../../components/ui/status/state-icon';
import { useCountedTime } from '../../../lib/format/counted-time';
import { lastPlaceOf } from '../drag/milestone-groups';
import { openMilestones } from '../task-editing/task-editor-form';
import { activeWords, hasStarted, mergedOfTotal, milestoneTitle } from './milestone-words';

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

/** The money and the counted time left of the active milestone; only this caption runs the page clock. */
function ActiveCaption({ pick, paused }: { pick: OverviewMilestonePick; paused: boolean }): ReactElement {
  const { money, left } = activeWords(pick, useCountedTime(pick.block.time, paused));
  return (
    <>
      <Box component="span" sx={{ color: 'secondary.main', fontFamily: 'var(--font-mono)' }}>
        {money}
      </Box>
      {` · ${left}`}
    </>
  );
}

function Caption({ pick, paused }: { pick: OverviewMilestonePick; paused: boolean }): ReactElement {
  if (hasStarted(pick)) return <ActiveCaption pick={pick} paused={paused} />;
  return <>{milestoneStatus(paused, pick.block, pick.status).word.toLowerCase()}</>;
}

/** One milestone of the panel, which takes a dropped task at its end unless it is accepted: its status icon, `M<n> · <title>`, merged of total, and for the active one, once it has started, its money, time left and bar; any other shows its status word. */
export function MilestoneRow({
  pick,
  backlog,
  paused,
  selected,
  onPick,
}: {
  pick: OverviewMilestonePick;
  /** The backlog the milestone is in: the row opens its page on this milestone. */
  backlog: string;
  /** Whether the backlog is paused, as its scope says. */
  paused: boolean;
  selected: boolean;
  /** A plain click: the panel writes the milestone word, so every other word of the page stays. */
  onPick: () => void;
}): ReactElement {
  return (
    <ListRow
      icon={<RunStateIcon view={milestoneStatus(paused, pick.block, pick.status)} size={20} />}
      title={milestoneTitle(pick)}
      figure={mergedOfTotal(pick)}
      caption={<Caption pick={pick} paused={paused} />}
      bar={hasStarted(pick) ? activeBar(pick) : undefined}
      selected={selected}
      href={`${backlogPath(backlog)}?milestone=${pick.number}` as Route}
      onClick={onPick}
      itemProps={openMilestones({ milestones: [pick] }).length > 0 ? lastPlaceOf(pick.number) : undefined}
    />
  );
}
