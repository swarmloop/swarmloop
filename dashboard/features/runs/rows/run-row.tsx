'use client';

import { Fragment } from 'react';
import type { ComponentProps, ReactElement, ReactNode } from 'react';
import Box from '@mui/material/Box';
import type { SxProps, Theme } from '@mui/material/styles';
import Tooltip from '@mui/material/Tooltip';
import type { RunSummary } from '@contract/api';
import { needsYou } from '@contract/views/run-list';
import { waitsOnWatchedMerge } from '@contract/states/waits';
import { openRunMs } from '../../../lib/format/elapsed';
import type { epicFigures } from '@contract/steps/epic-figures';
import type { RunEta } from '@contract/views/eta';
import { etaText } from '../../../lib/format/eta-words';
import { hoursMinutes, money, when } from '../../../lib/format/format';
import { runWord } from '../../../components/ui/run-word';
import { BacklogLabel } from '../../../components/ui/backlog-label';
import { RunStateIcon } from '../../../components/ui/status/state-icon';
import { toneColor } from '../../../components/ui/status/tone-color';
import { stepSegments } from '../../../components/ui/progress/step-segments';
import { ListRow } from '../../../components/ui/panel/list-row';
import { runPath } from '../../../lib/view-paths';
import { RowDelete, useRowReveal } from './row-delete';

const MONO = 'var(--font-mono)';

type Part = { text: string; tip?: string; sx?: SxProps<Theme> };

/** The parts of a line joined by a dot, each with its tip when it has one. */
function Joined({ parts }: { parts: Part[] }): ReactElement {
  return (
    <>
      {parts.map((part, index) => {
        const text = (
          <Box component="span" sx={part.sx}>
            {part.text}
          </Box>
        );
        return (
          <Fragment key={part.text}>
            {index > 0 ? ' · ' : null}
            {part.tip ? <Tooltip title={part.tip}>{text}</Tooltip> : text}
          </Fragment>
        );
      })}
    </>
  );
}

/** The line under the title: a run that needs you or has failed says its state in its tone; any other the step, time and cost, the cost in the money colour. An epic puts its task counts between its step and its cost. */
function RowFigures({
  run,
  view,
  figures,
  step,
  totals,
  extras,
}: {
  run: RunSummary;
  view: ReturnType<typeof runWord>;
  figures?: ReturnType<typeof epicFigures>;
  step: string;
  totals: { durationMs: number; usd: number };
  extras: Part[];
}): ReactElement {
  if (needsYou(run) || view.tone === 'error') {
    return <Joined parts={[{ text: view.word, tip: view.tip, sx: { color: toneColor(view.tone) } }, ...extras]} />;
  }
  const lead = [{ text: step }, ...(figures ? [] : [{ text: hoursMinutes(totals.durationMs) }])];
  const cost = {
    text: figures?.money ?? money(totals.usd),
    tip: figures?.moneyTip,
    sx: { fontFamily: MONO, color: 'secondary.main' },
  };
  return <Joined parts={[...lead, ...extras, cost].filter((part) => part.text)} />;
}

/** The estimate at the right of a row: `~24 min` while it has a time, the words of etaText otherwise (a run past its end says it takes longer than usual); the tooltip is etaText's. A run that waits for you has none: its line says so. */
function etaOfRow(eta: RunEta, now: number): { text: string; tip: string } {
  const words = etaText(eta, now);
  return words.leftMs === null ? words : { text: `~${hoursMinutes(words.leftMs)}`, tip: words.tip };
}

/** One run as a row of the panel: its state icon, title and time left, then its state or step, time and cost, and its step bar. */
export function RunRow({
  run,
  selected,
  now,
  backlog,
  figures,
  toggle = null,
  extras = [],
  bar,
  onOpen,
  onRemove,
}: {
  run: RunSummary;
  selected: boolean;
  now: number;
  /** Null on a list of every backlog's runs: the row names the run's own backlog then. A link to a run names no backlog. */
  backlog: string | null;
  /** An epic's time and money with the parts they add up from; the same figures as the run page. */
  figures?: ReturnType<typeof epicFigures>;
  /** The epic toggle at the start of line 1. */
  toggle?: ReactNode;
  /** The epic task summary, between the step and the cost on line 2. */
  extras?: Part[];
  /** The bar under the caption; the run's step bar when not given. */
  bar?: ComponentProps<typeof ListRow>['bar'];
  onOpen: (key: string) => void;
  onRemove: (run: RunSummary) => void;
}): ReactElement {
  const { shown, handlers } = useRowReveal();
  const view = runWord(run);
  // A top-level run whose work is done and that waits on its watched merge is still active: its line says what it waits for.
  const awaitingMerge = !run.parentKey && waitsOnWatchedMerge(run.state, run.stateReason);
  const workStep = view.tone === 'working' && run.state !== 'done' ? run.currentStep.replace(/[-_]/g, ' ') : '';
  const step = awaitingMerge ? view.word : workStep;
  // An epic's time is the server's wall clock; any other run adds the step it is in, which `durationMs` leaves out.
  const totals = run.epic ?? { durationMs: run.durationMs + openRunMs(run, now), usd: run.usd };
  const eta = run.eta && !needsYou(run) ? etaOfRow(run.eta, now) : null;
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
          {backlog === null && run.backlog ? (
            <Box component="div">
              <BacklogLabel label={run.backlog} />
            </Box>
          ) : null}
          <RowFigures run={run} view={view} figures={figures} step={step} totals={totals} extras={extras} />
        </>
      }
      bar={bar ?? steps}
      selected={selected}
      href={runPath(run.key)}
      onClick={() => onOpen(run.key)}
      toggle={toggle}
      action={<RowDelete run={run} shown={shown} onRemove={onRemove} />}
      itemProps={handlers}
    />
  );
}
