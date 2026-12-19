import type { ReactElement } from 'react';
import DataUsage from '@mui/icons-material/DataUsage';
import ErrorOutline from '@mui/icons-material/ErrorOutline';
import Memory from '@mui/icons-material/Memory';
import Paid from '@mui/icons-material/Paid';
import Schedule from '@mui/icons-material/Schedule';
import Undo from '@mui/icons-material/Undo';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Link from '@mui/material/Link';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import { duration } from '../../../../lib/format/format';
import { runPath } from '../../../../lib/view-paths';
import { useViewUrl } from '../../../../lib/view-url';
import { statusColor } from '../../../../lib/appearance/theme';
import { AttemptSelector } from '../../history/attempt-selector';
import { stepState } from '@contract/states/step-state';
import { toneColor } from '../../../../components/ui/status/tone-color';
import { stepLabel } from '../../status/phases';
import { problemId } from '../../transcript/cards/problem-card';
import { problemsLabel } from '../../transcript/feed';
import type { StepMetricKind } from '../../status/step-metrics';
import { stepMetrics } from '../../status/step-metrics';
import type { commandSummary } from '../../check-commands';
import { checksStatusWord } from '../../check-commands';
import { shownStatus } from '../../status/step-view';
import type { StepDescriptor, StepView } from '@contract/api';

/** A wait between two steps is shown from this long on. */
const PREPARED_SHOWN_MS = 30_000;

const stepMetricIcon: Partial<Record<StepMetricKind, typeof Schedule>> = {
  duration: Schedule,
  memory: Memory,
  spend: Paid,
  'tokens-in': DataUsage,
  'tokens-out': DataUsage,
};

/** `<runtime> · <model> · <effort>` for an agent step, and the reviewers of code review. The model id is code. */
export function Description({
  descriptor: { agent, reviewers },
  visit,
}: {
  descriptor: StepDescriptor;
  visit: StepView['visits'][number] | undefined;
}): ReactElement {
  const effort = visit?.effort ? (visit.effortNote === 'epic' ? `${visit.effort} (epic)` : visit.effort) : null;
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

/** `passed/run passed · n skipped · slowest: <command> <time>`, over the commands that run. */
function CommandsLine({ summary }: { summary: ReturnType<typeof commandSummary> }): ReactElement {
  const { passed, total, skipped, slowest } = summary;
  return (
    <Box component="span">
      {passed}/{total} passed
      {skipped > 0 ? ` · ${skipped} skipped` : ''}
      {slowest ? ` · slowest: ${slowest.command} ${duration(slowest.ms)}` : ''}
    </Box>
  );
}

/** The step name, the failed word of the run, and the Retry / Run again and Resume buttons. */
export function StepActions({
  step,
  runStatus,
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
      <Typography>{stepLabel(step)}</Typography>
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
          const state = stepState(status, null);
          return {
            key: item.key,
            label: String(item.attempt),
            color: toneColor(state.tone),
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

/** The link that scrolls to the first problem card of the step. */
export function ProblemLink({ problem, count }: { problem: string; count: number }): ReactElement {
  return (
    <Link
      href={`#${problemId(problem)}`}
      onClick={(event) => {
        event.preventDefault();
        document.getElementById(problemId(problem))?.scrollIntoView({ block: 'center' });
      }}
      sx={{ fontSize: 13, color: 'error.main', display: 'inline-flex', alignItems: 'center', gap: 0.5 }}
    >
      <ErrorOutline sx={{ fontSize: 16 }} />
      {problemsLabel(count)}
    </Link>
  );
}

/** The metrics of a visit: the wait before it, the checks line and the status, time and cost chips. */
export function VisitMetrics({
  visit,
  server,
  label,
  commands,
  shownAttempt,
  shownDuration,
  slowestPrepared,
}: {
  visit: StepView['visits'][number];
  server: boolean;
  label: string;
  commands?: ReturnType<typeof commandSummary>;
  shownAttempt: number;
  shownDuration: number;
  slowestPrepared: { command: string; ms: number } | null;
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
      {visit.preparedMs && visit.preparedMs > PREPARED_SHOWN_MS ? (
        <Box component="span">
          prepared in {duration(visit.preparedMs)}
          {slowestPrepared ? ` · slowest: ${slowestPrepared.command} ${duration(slowestPrepared.ms)}` : ''}
        </Box>
      ) : null}
      {commands ? <CommandsLine summary={commands} /> : null}
      {stepMetrics({
        server,
        status: checksStatusWord(label, commands),
        attempt: shownAttempt,
        durationMs: shownDuration,
        tokensIn: visit.tokensIn,
        tokensOut: visit.tokensOut,
        usd: visit.usd,
        memPeak: visit.memPeak,
      }).map((item) => {
        const Icon = item.kind === 'status' && label === 'returned' ? Undo : stepMetricIcon[item.kind];
        return (
          <Tooltip key={item.tip} title={item.tip}>
            <Box
              component="span"
              sx={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 0.5,
                color:
                  item.kind === 'status'
                    ? label === 'returned'
                      ? toneColor(stepState(label, null).tone)
                      : statusColor(label)
                    : undefined,
              }}
            >
              {Icon ? <Icon sx={{ fontSize: 16 }} /> : null}
              {item.text}
            </Box>
          </Tooltip>
        );
      })}
    </Box>
  );
}
