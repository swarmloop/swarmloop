'use client';

import type { ReactElement, ReactNode } from 'react';
import Box from '@mui/material/Box';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import { etaText } from '../../../../../lib/format/eta-words';
import { phaseLabel } from '../../../../../lib/format/phase-label';
import { hoursMinutes, localTime, money, tokens, when } from '../../../../../lib/format/format';
import { etaAt } from '@contract/views/eta';
import { epicFigures } from '@contract/steps/epic-figures';
import { personLabel } from '@contract/people/people';
import type { FlowView } from '@contract/api';
import { mainAtStartDetail, redMain } from './main-at-start';

const TIME_TIP =
  'Total time the steps have run. Reviewers that run together count as the slowest one, then the report and the remaining time in that step. Time waiting on a person, and time sitting idle after a failure, is not included.';

/** One figure of the card: a caption, the figure in the mono font and the words that say what it is. */
function Figure({
  caption,
  figure,
  color,
  tip,
  detail,
  children,
}: {
  caption: string;
  figure: string;
  color?: string;
  tip?: string;
  /** Facts that belong to the figure but not to its caption: the whole figure is the tooltip's trigger, so hover, focus and a tap show them. */
  detail?: ReactNode;
  children?: ReactNode;
}): ReactElement {
  const box = (
    <Box
      tabIndex={detail ? 0 : undefined}
      sx={{
        minWidth: 0,
        px: 2,
        py: 1.5,
        bgcolor: 'background.paper',
        '&:last-child:nth-of-type(odd)': { gridColumn: { xs: 'span 2', md: 'auto' } },
      }}
    >
      <Typography variant="caption" color="text.secondary" sx={{ textTransform: 'uppercase', letterSpacing: '0.06em' }}>
        {caption}
      </Typography>
      <Tooltip title={tip ?? ''}>
        <Typography sx={{ fontFamily: 'var(--font-mono)', fontSize: 20, color: color ?? 'text.primary' }}>
          {figure}
        </Typography>
      </Tooltip>
      <Typography variant="caption" color="text.secondary" component="div">
        {children}
      </Typography>
    </Box>
  );
  return detail ? (
    <Tooltip title={detail} enterTouchDelay={0} leaveTouchDelay={5000}>
      {box}
    </Tooltip>
  ) : (
    box
  );
}

/** `all from code review`, or the sections that sent it back when there are several. */
function returnsFrom(returns: FlowView['returns']): string {
  const sections = [...new Set(returns.filter((entry) => entry.count > 0).map((entry) => phaseLabel(entry.from)))];
  if (sections.length === 0) return 'none';
  return sections.length === 1 ? `all from ${sections[0]}` : sections.join(', ');
}

function Time({ flow, openMs, startedAt }: { flow: FlowView; openMs: number; startedAt: string | null }): ReactElement {
  const epic = flow.epic ? epicFigures(epicParts(flow), { money, duration: hoursMinutes }) : null;
  const since = flow.state === 'done' ? 'since' : 'running since';
  return (
    <Figure
      caption="Time"
      figure={epic ? epic.time : hoursMinutes(flow.metrics.durationMs + openMs)}
      tip={epic ? epic.timeTip : TIME_TIP}
    >
      {startedAt ? `${since} ${localTime(startedAt)}` : 'not started'}
    </Figure>
  );
}

function epicParts(flow: FlowView): Parameters<typeof epicFigures>[0] {
  return {
    epicUsd: flow.epic?.usd ?? 0,
    ownUsd: flow.metrics.usd,
    epicMs: flow.epic?.durationMs ?? 0,
    taskCount: flow.tasks?.length ?? 0,
    workedMs: null,
  };
}

function Cost({ flow }: { flow: FlowView }): ReactElement {
  const epic = flow.epic ? epicFigures(epicParts(flow), { money, duration: hoursMinutes }) : null;
  return (
    <Figure
      caption="Cost"
      figure={epic ? epic.money : money(flow.metrics.usd)}
      color="secondary.main"
      tip={epic ? epic.moneyTip : 'Session spend'}
    >
      {epic ? `${epic.tasksMoney} in its tasks` : `${tokens(flow.metrics.tokens)} tokens`}
    </Figure>
  );
}

function Left({ eta, now }: { eta: NonNullable<FlowView['eta']>; now: number }): ReactElement {
  const left = etaAt(eta, now);
  if (left.leftMs === null) {
    const words = etaText(left, now);
    return (
      <Figure caption="Left" figure={words.text} tip={words.tip}>
        rough estimate
      </Figure>
    );
  }
  return (
    <Figure
      caption="Left"
      figure={left.leftMs < 60_000 ? hoursMinutes(left.leftMs) : `~${hoursMinutes(left.leftMs)}`}
      tip="rough estimate"
    >
      {`done about ${localTime(left.doneAt)}`}
    </Figure>
  );
}

function Returns({ returns }: { returns: FlowView['returns'] }): ReactElement {
  const total = returns.reduce((sum, entry) => sum + entry.count, 0);
  return (
    <Figure caption="Returns" figure={String(total)} color={total > 0 ? 'info.main' : undefined}>
      {returnsFrom(returns)}
    </Figure>
  );
}

function Started({ flow, startedAt }: { flow: FlowView; startedAt: string | null }): ReactElement {
  const red = redMain(flow.mainAtStart);
  const by = flow.startedBy ? `by ${personLabel(flow.startedBy)}` : null;
  const takeover =
    flow.startedBy && flow.ownerSince
      ? `Owned by ${flow.startedBy} since ${when(flow.ownerSince)}, before personal tokens it ran as machine`
      : null;
  const lines = [...(takeover ? [takeover] : []), ...mainAtStartDetail(flow.mainAtStart)];
  return (
    <Figure
      caption="Started"
      figure={startedAt ? localTime(startedAt) : 'not started'}
      detail={lines.length > 0 ? lines.map((line) => <div key={line}>{line}</div>) : undefined}
    >
      {by || red ? (
        <Box>
          {by}
          {by && red ? ' · ' : null}
          {red ? (
            <Box component="span" sx={{ color: 'error.main' }}>
              main was red
            </Box>
          ) : null}
        </Box>
      ) : null}
    </Figure>
  );
}

/** The card of five figures under the state line: Time, Cost, Left, Returns and Started, each with its words. */
export function RunFigures({ flow, openMs, now }: { flow: FlowView; openMs: number; now: number }): ReactElement {
  const startedAt = flow.launches[0]?.createdAt ?? flow.stepStartedAt;
  return (
    <Box
      aria-label="Figures of the run"
      sx={{
        display: 'grid',
        gridTemplateColumns: { xs: '1fr 1fr', md: 'none' },
        gridAutoFlow: { md: 'column' },
        gridAutoColumns: { md: '1fr' },
        gap: '1px',
        bgcolor: 'divider',
        border: 1,
        borderColor: 'divider',
        borderRadius: 1,
        overflow: 'hidden',
      }}
    >
      <Time flow={flow} openMs={openMs} startedAt={startedAt} />
      <Cost flow={flow} />
      {flow.eta ? <Left eta={flow.eta} now={now} /> : null}
      <Returns returns={flow.returns} />
      <Started flow={flow} startedAt={startedAt} />
    </Box>
  );
}
