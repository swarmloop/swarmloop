import type { ReactElement, ReactNode } from 'react';
import Undo from '@mui/icons-material/Undo';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import { count, duration, hoursMinutes, tokens } from '../../../../lib/format/format';
import { runPath } from '../../../../lib/view-paths';
import { useViewUrl } from '../../../../lib/view-url';
import { statusColor } from '../../../../lib/appearance/theme';
import { AttemptSelector } from '../../logs/attempt-selector';
import { stepState } from '@contract/states/step-state';
import { toneColor } from '../../../../components/ui/status/tone-color';
import { stepLabel } from '../../status/phases';
import type { StepMetricKind } from '../../status/step-metrics';
import { stepMetrics } from '../../status/step-metrics';
import type { commandSummary } from '../../check-commands';
import { checksStatusWord } from '../../check-commands';
import { shownStatus } from '../../status/step-view';
import type { StepDescriptor, StepView } from '@contract/api';

/** A wait between two steps is shown from this long on. */
const PREPARED_SHOWN_MS = 30_000;

/** The word before a figure, as the figures line of the panel reads it. */
const stepMetricWord: Partial<Record<StepMetricKind, string>> = {
  duration: 'time',
  memory: 'memory',
  spend: 'cost',
  'tokens-in': 'tokens in',
  'tokens-out': 'out',
};

/** A time in whole minutes from one minute on, else in seconds: `29 min`, `42s`. */
function timeWords(ms: number): string {
  return ms >= 60_000 ? hoursMinutes(ms) : duration(ms);
}

/** What the figures line writes for one metric: its text and, for a token count, the exact figure for the tip. */
function figureText(
  item: ReturnType<typeof stepMetrics>[number],
  visit: StepView['visits'][number],
  durationMs: number,
): { text: string; tip: string } {
  if (item.kind === 'duration') {
    return { text: timeWords(durationMs), tip: item.tip };
  }
  if (item.kind === 'tokens-in') {
    return { text: tokens(visit.tokensIn), tip: `${item.tip}: ${count(visit.tokensIn)}` };
  }
  if (item.kind === 'tokens-out') {
    return { text: tokens(visit.tokensOut), tip: `${item.tip}: ${count(visit.tokensOut)}` };
  }
  return { text: item.text, tip: item.tip };
}

/** The effort of a visit, with `(epic)` when it was set by an epic; null when it has none. */
function effortOf(visit: StepView['visits'][number] | undefined): string | null {
  if (!visit?.effort) {
    return null;
  }
  return visit.effortNote === 'epic' ? `${visit.effort} (epic)` : visit.effort;
}

/** `<runtime> · <model> · <effort>` for an agent step, and the reviewers of code review. The model id is code. */
export function Description({
  descriptor: { agent, reviewers },
  visit,
}: {
  descriptor: StepDescriptor;
  visit: StepView['visits'][number] | undefined;
}): ReactElement {
  const effort = effortOf(visit);
  return (
    <>
      {agent ? (
        <>
          {agent.runtime} ·{' '}
          <Box component="span" sx={{ fontFamily: 'var(--font-mono)' }}>
            {agent.model}
          </Box>
          {effort ? ` · ${effort}` : ''}
        </>
      ) : null}
      {agent && reviewers ? ' · ' : null}
      {reviewers ? `reviewers: ${reviewers.map((item) => item.name).join(', ')}` : null}
    </>
  );
}

/** The start of the figures line: the model of an agent step with its runtime on hover, its effort and the reviewers of code review. The visit's model comes first: it is the model the visit ran on, and null while the visit runs, so the descriptor's model shows then. */
export function ModelFigures({
  descriptor: { agent, reviewers },
  visit,
}: {
  descriptor: StepDescriptor;
  visit: StepView['visits'][number] | undefined;
}): ReactElement {
  const effort = effortOf(visit);
  return (
    <>
      {agent ? (
        <Tooltip title={`Runs on ${agent.runtime}`}>
          <Figure word="model" text={visit?.model ?? agent.model} />
        </Tooltip>
      ) : null}
      {effort ? <Figure word="effort" text={effort} /> : null}
      {reviewers ? <span>{`reviewers: ${reviewers.map((item) => item.name).join(', ')}`}</span> : null}
    </>
  );
}

/** A word and its figure in the mono font. */
function Figure({ word, text, color }: { word?: string; text: string; color?: string }): ReactElement {
  return (
    <Box component="span" sx={{ display: 'inline-flex', gap: 0.75 }}>
      {word ? <span>{word}</span> : null}
      <Box component="span" sx={{ fontFamily: 'var(--font-mono)', color: color ?? 'text.primary' }}>
        {text}
      </Box>
    </Box>
  );
}

/** `in line <time> · ran <time> · passed <n> · skipped <n>` of a checks visit: the wait for a check place, the time they ran and the counts. */
function CommandsLine({
  summary,
  preparedMs,
}: {
  summary: ReturnType<typeof commandSummary>;
  preparedMs: number | null | undefined;
}): ReactElement {
  const { passed, skipped, ranMs } = summary;
  return (
    <>
      {preparedMs !== null && preparedMs !== undefined ? <Figure word="in line" text={duration(preparedMs)} /> : null}
      {ranMs !== null ? <Figure word="ran" text={duration(ranMs)} /> : null}
      <Figure word="passed" text={String(passed)} />
      {skipped > 0 ? <Figure word="skipped" text={String(skipped)} /> : null}
    </>
  );
}

const stateColor = (state: string): string =>
  state === 'returned' ? toneColor(stepState(state, null).tone) : statusColor(state);

/** The dot before the state word of the chip. */
function StateDot(): ReactElement {
  return (
    <Box
      component="span"
      sx={{ width: 7, height: 7, borderRadius: '50%', bgcolor: 'currentcolor', ml: '8px !important' }}
    />
  );
}

/** The step name with its state chip, the failed word of the run, and the Retry / Run again and Resume buttons. */
export function StepActions({
  step,
  runStatus,
  state,
  replay,
  both,
  label,
  onReplay,
  onResume,
  resumeLabel,
  resumeTip,
}: {
  step: string;
  runStatus?: string;
  /** The state word of the shown visit; none while the step has not run. */
  state: string | null;
  replay: boolean;
  both: boolean;
  label: string;
  onReplay?: () => void;
  onResume?: () => void;
  resumeLabel: string;
  resumeTip: string;
}): ReactElement {
  return (
    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexShrink: 0 }}>
      <Typography sx={{ fontSize: 20, fontWeight: 600, lineHeight: 1.3 }}>{stepLabel(step)}</Typography>
      {state ? (
        <Chip
          size="small"
          icon={state === 'returned' ? <Undo /> : <StateDot />}
          label={state}
          sx={{
            color: stateColor(state),
            bgcolor: 'color-mix(in srgb, currentcolor 14%, transparent)',
            '& .MuiChip-icon': { color: 'inherit' },
          }}
        />
      ) : null}
      {!step.startsWith('code-review-') && runStatus === 'failed' ? (
        <Typography sx={{ fontSize: 12, color: statusColor(runStatus) }}>{runStatus}</Typography>
      ) : null}
      {replay ? (
        <Tooltip describeChild title="Starts this step again from the beginning">
          <Button size="small" variant={both ? 'outlined' : 'contained'} onClick={onReplay}>
            {label === 'failed' ? 'Retry' : 'Run again'}
          </Button>
        </Tooltip>
      ) : null}
      {onResume ? (
        <Tooltip describeChild title={resumeTip}>
          <Button size="small" variant="contained" onClick={onResume}>
            {resumeLabel}
          </Button>
        </Tooltip>
      ) : null}
    </Box>
  );
}

/** The selector of the visits of a step; picking one writes its attempt to the path, and the latest visit writes none, so the feed follows it. */
export function VisitSelector({
  runKey,
  view,
  attempt,
  runStatus,
  step,
}: {
  runKey: string;
  view: StepView;
  attempt: number;
  runStatus?: string;
  step: string;
}): ReactElement {
  const { go } = useViewUrl();
  return (
    <Box sx={{ flex: '1 1 auto', minWidth: 0, display: 'flex', justifyContent: 'flex-end' }}>
      <AttemptSelector
        items={view.visits.map((item, index) => {
          const status = shownStatus(
            item.status,
            index === view.visits.length - 1,
            runStatus,
            step,
            item.decision,
            item.killReason,
          );
          return {
            key: item.key,
            label: String(item.attempt),
            menuText: `${item.attempt} · ${status} · ${duration(item.durationMs)}`,
          };
        })}
        selected={view.visits[attempt]?.key}
        onSelect={(key) => {
          const index = view.visits.findIndex((item) => item.key === key);
          const latest = index === view.visits.length - 1;
          go({ path: runPath(runKey, latest ? { step } : { step, attempt: view.visits[index].attempt }) });
        }}
      />
    </Box>
  );
}

/** The figures of a visit on one line: the model, the wait before it, its slowest command, the checks line, the time, cost and tokens. */
export function VisitMetrics({
  visit,
  server,
  label,
  commands,
  shownAttempt,
  shownDuration,
  lead,
}: {
  visit: StepView['visits'][number];
  server: boolean;
  label: string;
  commands?: ReturnType<typeof commandSummary>;
  shownAttempt: number;
  shownDuration: number;
  /** What the line starts with: the model of an agent step. */
  lead?: ReactNode;
}): ReactElement {
  return (
    <Box
      sx={{
        mt: 1.5,
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        columnGap: 2,
        rowGap: 0.75,
        fontSize: 13,
        color: 'text.secondary',
      }}
    >
      {lead}
      {!commands && visit.preparedMs && visit.preparedMs > PREPARED_SHOWN_MS ? (
        <Box component="span">prepared in {duration(visit.preparedMs)}</Box>
      ) : null}
      {visit.slowestPrepared ? (
        <Box component="span">{`slowest before the attempt: ${visit.slowestPrepared.command} ${duration(visit.slowestPrepared.ms)}`}</Box>
      ) : null}
      {commands ? <CommandsLine summary={commands} preparedMs={visit.preparedMs} /> : null}
      {stepMetrics({
        server,
        status: checksStatusWord(label, commands),
        attempt: shownAttempt,
        durationMs: shownDuration,
        tokensIn: visit.tokensIn,
        tokensOut: visit.tokensOut,
        usd: visit.usd,
        memPeak: visit.memPeak,
      })
        .filter((item) => item.kind !== 'status' && item.kind !== 'attempt' && !(commands && item.kind === 'duration'))
        .map((item) => {
          const { text, tip } = figureText(item, visit, shownDuration);
          return (
            <Tooltip key={item.tip} title={tip}>
              <Figure
                word={stepMetricWord[item.kind]}
                text={text}
                color={item.kind === 'spend' ? 'secondary.main' : undefined}
              />
            </Tooltip>
          );
        })}
    </Box>
  );
}
