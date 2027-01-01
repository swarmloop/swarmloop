import type { ReactElement, ReactNode } from 'react';
import type { OverviewBlock } from '@contract/api';
import type { BacklogView } from '@contract/backlog/backlog';
import type { StateWord } from '@contract/states/state-words';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { useCountedTime } from '../../../lib/format/counted-time';
import { hoursMinutes, money } from '../../../lib/format/format';
import { FigureCard } from '../cards/figure-card';
import { Segments } from '../progress/segments';
import { RunStateIcon } from '../status/state-icon';
import { MERGE_MODE_WORDS } from './merge-mode-words';
import { type MilestoneStatusWords, milestoneStatusWords } from './status';

interface MilestoneProgressProps {
  /** The figures of the picked milestone, or of All milestones. */
  block: OverviewBlock;
  mergeMode: BacklogView['mergeMode'];
  paused: boolean;
  /** The buttons at the right of the status line. */
  actions?: ReactNode;
  /** Drawn at the right of the merge mode line. */
  aside?: ReactNode;
}

const STATUS_ICONS: Record<MilestoneStatusWords, StateWord> = {
  'In progress': { word: 'In progress', tip: '', tone: 'working', icon: 'working' },
  Paused: { word: 'Paused', tip: '', tone: 'neutral', icon: 'paused' },
  Done: { word: 'Done', tip: '', tone: 'done', icon: 'merged' },
  'Not started': { word: 'Not started', tip: '', tone: 'neutral', icon: 'not-started' },
};

const mono = { fontFamily: 'var(--font-mono)' };

function Count({ color, children }: { color: string; children: ReactNode }): ReactElement {
  return (
    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
      <Box aria-hidden sx={{ width: 8, height: 8, borderRadius: '2px', bgcolor: color, flexShrink: 0 }} />
      <Typography variant="body2" component="span">
        {children}
      </Typography>
    </Box>
  );
}

function Figure({ children }: { children: ReactNode }): ReactElement {
  return (
    <Box component="span" sx={{ ...mono, color: 'text.primary' }}>
      {children}
    </Box>
  );
}

function TimeLeft({ time: sent }: { time: OverviewBlock['time'] }): ReactElement {
  const time = useCountedTime(sent);
  if (time.leftMs === null) {
    return (
      <Typography variant="body2" color="text.secondary">
        {time.noEstimate ?? 'no estimate'}
      </Typography>
    );
  }
  return (
    <Typography variant="body2" color="text.secondary">
      {'about '}
      <Box component="span" sx={{ fontWeight: 600, color: 'text.primary' }}>
        {hoursMinutes(time.leftMs)}
      </Box>
      {' left'}
    </Typography>
  );
}

/** The milestone's progress in one card: its status line with the page's actions, a ring of merged, running and the rest, the counts, money and time left beside it, and the merge mode below. */
export function MilestoneProgress({ block, mergeMode, paused, actions, aside }: MilestoneProgressProps): ReactElement {
  const { tasks, time, money: spent } = block;
  const status = milestoneStatusWords(paused, block);
  return (
    <FigureCard component="section" aria-label="Milestone progress" sx={{ p: 2, display: 'grid', gap: 2 }}>
      <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1.5, minHeight: 32 }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mr: 'auto' }}>
          <RunStateIcon view={STATUS_ICONS[status]} size={16} />
          <Typography variant="subtitle2" component="h2">
            {status}
          </Typography>
        </Box>
        {actions}
      </Box>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 2.5 }}>
        <Box sx={{ width: 120, flexShrink: 0 }}>
          <Segments
            shape="ring"
            label="Tasks"
            segments={[
              { key: 'merged', value: tasks.merged, color: 'var(--chart-done)', label: 'merged' },
              { key: 'running', value: tasks.running, color: 'var(--chart-active)', label: 'running' },
              { key: 'waiting', value: tasks.waiting, color: 'divider', label: 'waiting' },
            ]}
          >
            <Typography component="p" sx={{ fontSize: '1.75rem', fontWeight: 500, lineHeight: 1 }}>
              {`${tasks.percent}%`}
            </Typography>
            <Typography variant="caption" color="text.secondary">
              merged
            </Typography>
          </Segments>
        </Box>
        <Box sx={{ display: 'grid', gap: 0.75, minWidth: 0 }}>
          <Count color="var(--chart-done)">
            <Figure>{tasks.merged}</Figure>
            {` of ${tasks.total} merged`}
          </Count>
          <Count color="var(--chart-active)">
            <Figure>{tasks.running}</Figure>
            {' running'}
          </Count>
          <Typography variant="body2" color="text.secondary">
            <Box component="span" sx={{ ...mono, color: 'secondary.main' }}>
              {money(spent.total.usd)}
            </Box>
            {' so far'}
          </Typography>
          <TimeLeft time={time} />
        </Box>
      </Box>
      <Box
        sx={{
          display: 'flex',
          alignItems: 'center',
          flexWrap: 'wrap',
          columnGap: 1.5,
          borderTop: 1,
          borderColor: 'divider',
          pt: 1.5,
        }}
      >
        <Typography variant="body2" color="text.secondary">
          {MERGE_MODE_WORDS[mergeMode]}
        </Typography>
        {aside ? <Box sx={{ ml: 'auto' }}>{aside}</Box> : null}
      </Box>
    </FigureCard>
  );
}
