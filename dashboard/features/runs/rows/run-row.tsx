'use client';

import { Fragment } from 'react';
import type { ComponentProps, ReactElement, ReactNode } from 'react';
import Box from '@mui/material/Box';
import Tooltip from '@mui/material/Tooltip';
import type { RunSummary } from '@contract/api';
import { needsYou } from '@contract/views/run-list';
import { openRunMs } from '../../../lib/format/elapsed';
import type { epicFigures } from '@contract/steps/epic-figures';
import { etaAt } from '@contract/views/eta';
import type { RunEta } from '@contract/views/eta';
import { etaText } from '../../../lib/format/eta-words';
import { hoursMinutes, money, when } from '../../../lib/format/format';
import { runWord } from '../../run';
import { RunStateIcon } from '../../../components/ui/status/state-icon';
import { toneColor } from '../../../components/ui/status/tone-color';
import { stepSegments } from '../../../components/ui/progress/step-segments';
import { ListRow } from '../../../components/ui/panel/list-row';
import { backlogHref } from '../../shell';
import { RowDelete, useRowReveal } from './row-delete';

const MONO = 'var(--font-mono)';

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

/** One run as a row of the panel: its state icon, title and time left, then its state or step, time and cost, and its step bar. */
export function RunRow({
  run,
  selected,
  now,
  backlog,
  figures,
  toggle = null,
  extras = null,
  bar,
  onOpen,
  onRemove,
}: {
  run: RunSummary;
  selected: boolean;
  now: number;
  /** The selected backlog's name: the link carries it as the `in` word. */
  backlog: string | null;
  /** An epic's time and money with the parts they add up from; the same figures as the run page. */
  figures?: ReturnType<typeof epicFigures>;
  /** The epic toggle at the start of line 1. */
  toggle?: ReactNode;
  /** The epic task summary at the end of line 2. */
  extras?: ReactNode;
  /** The bar under the caption; the run's step bar when not given. */
  bar?: ComponentProps<typeof ListRow>['bar'];
  onOpen: (key: string) => void;
  onRemove: (run: RunSummary) => void;
}): ReactElement {
  const { shown, handlers } = useRowReveal();
  const view = runWord(run);
  const step = view.tone === 'working' && run.state !== 'done' ? run.currentStep.replace(/[-_]/g, ' ') : '';
  // An epic's time is the server's wall clock; any other run adds the step it is in, which `durationMs` leaves out.
  const totals = run.epic ?? { durationMs: run.durationMs + openRunMs(run, now), usd: run.usd };
  const eta = run.eta ? etaOfRow(run.eta, now) : null;
  const steps = run.steps ? { segments: stepSegments(run.steps), label: `${run.steps.done} steps done` } : undefined;
  return (
    <ListRow
      icon={<RunStateIcon view={view} size={20} />}
      title={run.title}
      titleTip={`Started ${when(run.createdAt)} · Last change ${when(run.updatedAt)}`}
      figure={eta?.text}
      figureTip={eta?.tip}
      caption={
        <>
          <RowFigures run={run} view={view} figures={figures} step={step} totals={totals} />
          {extras}
        </>
      }
      bar={bar ?? steps}
      selected={selected}
      href={backlogHref(`/runs/${run.key}`, backlog)}
      onClick={() => onOpen(run.key)}
      toggle={toggle}
      action={<RowDelete run={run} shown={shown} onRemove={onRemove} />}
      itemProps={handlers}
    />
  );
}
