import type { ReactElement, ReactNode } from 'react';
import AccountTree from '@mui/icons-material/AccountTree';
import CallSplit from '@mui/icons-material/CallSplit';
import Dns from '@mui/icons-material/Dns';
import ErrorOutline from '@mui/icons-material/ErrorOutline';
import Person from '@mui/icons-material/Person';
import SmartToy from '@mui/icons-material/SmartToy';
import Avatar from '@mui/material/Avatar';
import Box from '@mui/material/Box';
import LinearProgress from '@mui/material/LinearProgress';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import { clock } from '../../../lib/format';
import { SIZE, SPACE } from './tokens';
import type { Actor, ActorKind } from './transcript-actors';
import type { Side } from './transcript-model';
import type { Problem } from './transcript-problems';

const ICONS = { server: Dns, agent: SmartToy, person: Person, pipeline: AccountTree, git: CallSplit } satisfies Record<
  ActorKind,
  typeof Dns
>;

/** The bar along the top edge of a card whose work is still running. */
export function BubbleProgress({ ms }: { ms: number }): ReactElement {
  return (
    <LinearProgress
      variant={ms === 0 ? 'determinate' : 'indeterminate'}
      value={100}
      sx={{ position: 'absolute', top: 0, left: 0, right: 0, height: SIZE.progress }}
    />
  );
}

/** The top line of a card: who speaks (once per run of cards), the error mark, the title or cause, the lane and the time. */
export function BubbleHeader({
  side,
  actor,
  grouped,
  problem,
  shown,
  phone,
  time,
}: {
  side: Side;
  actor: Actor;
  grouped: boolean;
  problem: Problem | null;
  shown: string;
  phone: boolean;
  time: string;
}): ReactElement {
  const Icon = ICONS[actor.kind];
  return (
    <Box
      sx={{
        display: 'flex',
        alignItems: 'center',
        gap: SPACE.part,
        minWidth: 0,
        color: problem ? 'error.main' : undefined,
      }}
    >
      {grouped ? null : (
        <>
          <Avatar
            sx={{
              width: SIZE.avatar,
              height: SIZE.avatar,
              bgcolor: 'background.default',
              color: 'text.secondary',
              '& svg': { fontSize: SIZE.avatarIcon },
            }}
          >
            <Icon aria-hidden />
          </Avatar>
          <Typography variant="subtitle2" noWrap>
            {actor.name}
          </Typography>
        </>
      )}
      {problem ? (
        <>
          <ErrorOutline fontSize="small" aria-hidden />
          <Typography variant="subtitle2" component="span">
            Error
          </Typography>
        </>
      ) : null}
      <Tooltip title={shown}>
        <Typography
          variant="body2"
          noWrap
          sx={{ flex: '1 1 auto', minWidth: 0, color: problem ? 'inherit' : 'text.secondary' }}
        >
          {shown}
        </Typography>
      </Tooltip>
      {phone ? (
        <Typography variant="caption" color="text.secondary">
          {side === 'right' ? 'Input' : 'Step'}
        </Typography>
      ) : null}
      {time ? (
        <Tooltip title={time}>
          <Typography variant="caption" color="text.secondary" component="time" dateTime={time}>
            {clock(time)}
          </Typography>
        </Tooltip>
      ) : null}
    </Box>
  );
}

/** The footer chips of a card: where its problem came from, and what its card adds. */
export function BubbleFooter({
  meta,
  problem,
  eventId,
}: {
  meta: ReactNode;
  problem: Problem | null;
  eventId: string;
}): ReactElement | null {
  if (!meta && !problem) {
    return null;
  }
  return (
    <Tooltip
      title={
        <>
          {problem ? `${problem.action} · id ${eventId}` : null} {meta}
        </>
      }
    >
      <Typography
        data-testid="card-meta"
        variant="caption"
        color="text.secondary"
        component="div"
        noWrap
        sx={{ display: 'flex', gap: SPACE.part, overflow: 'hidden', whiteSpace: 'nowrap' }}
      >
        {problem ? <span>{`${problem.action} · id ${eventId}`}</span> : null}
        {meta ? <span>{meta}</span> : null}
      </Typography>
    </Tooltip>
  );
}
