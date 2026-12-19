'use client';

import { Fragment } from 'react';
import type { ReactElement, ReactNode } from 'react';
import Box from '@mui/material/Box';
import ListItem from '@mui/material/ListItem';
import ListItemButton from '@mui/material/ListItemButton';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import type { RunSummary } from '@contract/api';
import { needsYou } from '@contract/views/run-list';
import { BacklogLabel } from '../../../components/ui/backlog-label';
import { openRunMs } from '../../../lib/format/elapsed';
import type { epicFigures } from '@contract/steps/epic-figures';
import { etaAt } from '@contract/views/eta';
import type { RunEta } from '@contract/views/eta';
import { etaText } from '../../../lib/format/eta-words';
import { hoursMinutes, money, when } from '../../../lib/format/format';
import { runWord } from '../../run';
import { RunStateIcon } from '../../../components/ui/status/state-icon';
import { toneColor } from '../../../components/ui/status/tone-color';
import { Segments } from '../../../components/ui/progress/segments';
import { stepSegments } from '../../../components/ui/progress/step-segments';
import { RowDelete, useRowReveal } from './row-delete';
import { rowButtonSx } from './row-style';

const MONO = 'var(--font-mono)';

const ELLIPSIS = {
  display: '-webkit-box',
  WebkitBoxOrient: 'vertical',
  WebkitLineClamp: 2,
  overflow: 'hidden',
  overflowWrap: 'anywhere',
} as const;

/** The line under the title: a run that needs you says its state in its tone; any other the step, time and cost, the cost in the money colour. */
function RowFigures({
  run,
  view,
  figures,
  step,
  totals,
}: {
  run: RunSummary;
  view: ReturnType<typeof runWord>;
  figures?: ReturnType<typeof epicFigures>;
  step: string;
  totals: { durationMs: number; usd: number };
}): ReactElement {
  if (needsYou(run)) {
    return (
      <Tooltip title={view.tip}>
        <Box component="span" sx={{ color: toneColor(view.tone) }}>
          {view.tone === 'error' ? `${view.word} · waits for you` : view.word}
        </Box>
      </Tooltip>
    );
  }
  const parts = [
    { text: step },
    { text: figures?.time ?? hoursMinutes(totals.durationMs), tip: figures?.timeTip },
    { text: figures?.money ?? money(totals.usd), tip: figures?.moneyTip, sx: { fontFamily: MONO, color: 'secondary.main' } },
  ].filter((part) => part.text);
  return (
    <>
      {parts.map((part, index) => (
        <Fragment key={part.text}>
          {index > 0 ? ' · ' : null}
          {part.tip ? (
            <Tooltip title={part.tip}>
              <Box component="span" sx={part.sx}>
                {part.text}
              </Box>
            </Tooltip>
          ) : (
            <Box component="span" sx={part.sx}>
              {part.text}
            </Box>
          )}
        </Fragment>
      ))}
    </>
  );
}

/** The estimate at the right of a row: `~24 min` while it has a time, the words of etaText otherwise; the tooltip is etaText's. */
function etaOfRow(eta: RunEta, now: number): { text: string; tip: string } {
  const words = etaText(eta, now);
  const { leftMs } = etaAt(eta, now);
  return leftMs === null ? words : { text: `~${hoursMinutes(leftMs)}`, tip: words.tip };
}

/** One run: its state icon, title and time left, then its step, time and cost, its backlog and its step bar. */
export function RunRow({
  run,
  selected,
  now,
  figures,
  toggle = null,
  extras = null,
  onOpen,
  onRemove,
}: {
  run: RunSummary;
  selected: boolean;
  now: number;
  /** An epic's time and money with the parts they add up from; the same figures as the run page. */
  figures?: ReturnType<typeof epicFigures>;
  /** The epic toggle at the start of line 1. */
  toggle?: ReactNode;
  /** The epic task summary at the end of line 2. */
  extras?: ReactNode;
  onOpen: (key: string) => void;
  onRemove: (run: RunSummary) => void;
}): ReactElement {
  const { shown, handlers } = useRowReveal();
  const view = runWord(run);
  const step = view.tone === 'working' && run.state !== 'done' ? run.currentStep.replace(/[-_]/g, ' ') : '';
  // An epic's time is the server's wall clock; any other run adds the step it is in, which `durationMs` leaves out.
  const totals = run.epic ?? { durationMs: run.durationMs + openRunMs(run, now), usd: run.usd };
  const eta = run.eta ? etaOfRow(run.eta, now) : null;
  return (
    <ListItem disablePadding disableGutters sx={{ mb: 0.5 }} {...handlers}>
      <ListItemButton
        component="div"
        data-nav
        selected={selected}
        onClick={() => onOpen(run.key)}
        sx={{ ...rowButtonSx(selected), alignItems: 'flex-start', py: 0.75, px: 1 }}
      >
        <Box sx={{ width: '100%', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 0.25 }}>
          <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 0.75, minWidth: 0 }}>
            {toggle}
            <Box sx={{ pt: 0.25, display: 'flex' }}>
              <RunStateIcon view={view} size={16} />
            </Box>
            <Tooltip title={`Started ${when(run.createdAt)} · Last change ${when(run.updatedAt)}`}>
              <Typography variant="body2" sx={{ fontWeight: 600, flex: 1, minWidth: 0, ...ELLIPSIS }}>
                {run.title}
              </Typography>
            </Tooltip>
            {eta ? (
              <Tooltip title={eta.tip}>
                <Typography
                  variant="caption"
                  color="text.secondary"
                  sx={{ flexShrink: 0, fontFamily: MONO, fontVariantNumeric: 'tabular-nums' }}
                >
                  {eta.text}
                </Typography>
              </Tooltip>
            ) : null}
            <RowDelete run={run} shown={shown} onRemove={onRemove} />
          </Box>
          <Typography
            variant="caption"
            color="text.secondary"
            component="div"
            sx={{ pl: toggle ? 3.5 : 0, ml: 2.75, fontVariantNumeric: 'tabular-nums', minWidth: 0 }}
          >
            <RowFigures run={run} view={view} figures={figures} step={step} totals={totals} />
            {extras}
          </Typography>
          {run.backlog ? (
            <Box sx={{ pl: toggle ? 3.5 : 0, ml: 2.75, typography: 'caption', color: 'text.secondary' }}>
              <BacklogLabel label={run.backlog} />
            </Box>
          ) : null}
          {run.steps ? (
            <Box sx={{ pl: toggle ? 3.5 : 0, ml: 2.75 }}>
              <Segments shape="bar" segments={stepSegments(run.steps)} label={`${run.steps.done} steps done`} size="thin" />
            </Box>
          ) : null}
        </Box>
      </ListItemButton>
    </ListItem>
  );
}
