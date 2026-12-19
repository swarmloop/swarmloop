import type { ReactElement } from 'react';
import Link from 'next/link';
import Box from '@mui/material/Box';
import CheckCircle from '@mui/icons-material/CheckCircle';
import ListItemButton from '@mui/material/ListItemButton';
import Typography from '@mui/material/Typography';
import type { BacklogFigures } from '@contract/backlog/figures';
import { Segments } from '../../../components/ui/progress/segments';
import { backlogPath } from '../../../lib/endpoints/backlog-path';
import { NotStartedIcon } from '../../../components/ui/status/not-started-icon';
import { toneColor } from '../../../components/ui/status/tone-color';
import { WorkingIcon } from '../../../components/ui/status/working-icon';
import {
  blockedWords,
  changedWords,
  doneLine,
  mergedOfTotal,
  notStartedLine,
  workingFigures,
  workingLine,
} from './row-words';

const MONO = { fontFamily: 'var(--font-mono)' };

function Money({ children }: { children: string }): ReactElement {
  return (
    <Box component="span" sx={{ color: 'secondary.main', ...MONO }}>
      {children}
    </Box>
  );
}

function StateIcon({ figures }: { figures: BacklogFigures }): ReactElement {
  if (figures.group === 'done') {
    return <CheckCircle fontSize="small" sx={{ color: 'success.main' }} titleAccess="Done" />;
  }
  if (figures.group === 'working' && figures.scope.working.count > 0) {
    return <WorkingIcon fontSize="small" sx={{ color: toneColor('working') }} titleAccess="Running" />;
  }
  return <NotStartedIcon fontSize="small" sx={{ color: 'text.secondary' }} titleAccess="Not started" />;
}

function ActiveBar({ figures }: { figures: BacklogFigures }): ReactElement | null {
  const { active } = figures;
  if (active === null) {
    return null;
  }
  return (
    <Segments
      shape="bar"
      label={`Milestone ${active.number}`}
      segments={[
        { key: 'merged', value: active.merged, color: 'success.main', label: 'merged' },
        { key: 'running', value: active.running, color: 'var(--chart-active)', label: 'running' },
        { key: 'blocked', value: active.blocked, color: 'error.main', label: 'blocked' },
        { key: 'waiting', value: active.waiting, color: 'action.disabled', label: 'waiting' },
      ]}
    />
  );
}

function WorkingWords({ figures }: { figures: BacklogFigures }): ReactElement {
  const line = workingLine(figures);
  const stats = workingFigures(figures);
  const blocked = blockedWords(figures);
  return (
    <>
      <Typography variant="caption" color="text.secondary" noWrap title={line} sx={{ display: 'block' }}>
        {line}
      </Typography>
      <ActiveBar figures={figures} />
      <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
        {stats ? (
          <>
            <Money>{stats.money}</Money>
            {' · '}
            {stats.left}
          </>
        ) : null}
        {stats && blocked ? ' · ' : null}
        {blocked ? (
          <Box component="span" sx={{ color: 'error.main' }}>
            {blocked}
          </Box>
        ) : null}
      </Typography>
    </>
  );
}

function RowWords({ figures, now }: { figures: BacklogFigures; now: Date }): ReactElement {
  if (figures.group === 'working') {
    return <WorkingWords figures={figures} />;
  }
  const done = figures.group === 'done' ? doneLine(figures, now) : null;
  const line = done ? done.words : notStartedLine(figures);
  return (
    <>
      <Typography variant="caption" color="text.secondary" noWrap title={line} sx={{ display: 'block' }}>
        {line}
        {done ? (
          <>
            {' · '}
            <Money>{done.money}</Money>
          </>
        ) : null}
      </Typography>
      {figures.group === 'not-started' ? (
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
          {changedWords(figures, now)}
        </Typography>
      ) : null}
    </>
  );
}

/** One backlog of the list: its state icon, name and merged/total, then the words of its group. */
export function BacklogRow({
  figures,
  selected,
  onPick,
}: {
  figures: BacklogFigures;
  selected: boolean;
  onPick?: () => void;
}): ReactElement {
  const merged = mergedOfTotal(figures);
  return (
    <ListItemButton
      component={Link}
      href={backlogPath(figures.backlog)}
      scroll={false}
      selected={selected}
      aria-current={selected ? 'page' : undefined}
      onClick={onPick}
      sx={{
        position: 'relative',
        flexDirection: 'column',
        alignItems: 'stretch',
        gap: 0.5,
        '&.Mui-selected, &.Mui-selected:hover': { bgcolor: 'background.paper' },
        '&.Mui-selected::before': {
          content: '""',
          position: 'absolute',
          left: 0,
          top: 0,
          bottom: 0,
          width: 3,
          bgcolor: 'primary.main',
        },
      }}
    >
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
        <StateIcon figures={figures} />
        <Typography sx={{ flex: 1, minWidth: 0, fontWeight: 500 }} noWrap>
          {figures.backlog}
        </Typography>
        {merged ? (
          <Typography variant="body2" color="text.secondary" sx={MONO}>
            {merged}
          </Typography>
        ) : null}
      </Box>
      <RowWords figures={figures} now={new Date()} />
    </ListItemButton>
  );
}
