import type { ReactElement, ReactNode } from 'react';
import CheckCircleOutline from '@mui/icons-material/CheckCircleOutline';
import ErrorOutline from '@mui/icons-material/ErrorOutline';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import type { CheckCommandView } from '@contract/api';
import { FigureCard } from '../../../../../components/ui/cards/figure-card';
import { Segments } from '../../../../../components/ui/progress/segments';
import { duration } from '../../../../../lib/format/format';
import { commandCounts, commandsRanMs, waitsForSlot } from '../../../check-commands';

/** Why the checks that did not run were left out, as the server records it for a command whose paths did not change. */
const SKIPPED_CAPTION = 'no change in their paths';

/** The one line over the bar: how the attempt's checks stand. */
function headline(counts: ReturnType<typeof commandCounts>, commands: CheckCommandView[]): string {
  const ran = counts.total - counts.skipped;
  if (counts.failed > 0) {
    return `${counts.failed} of ${ran} checks failed`;
  }
  if (waitsForSlot(commands)) {
    return 'The checks wait for a free check slot';
  }
  if (counts.running + counts.queued > 0) {
    return `${counts.passed} of ${ran} checks passed so far`;
  }
  return counts.passed > 0 ? 'All checks passed' : 'No check ran';
}

/** One figure of the card: its words over the figure in the mono font, with a caption under it when there is one. */
function Cell({ label, value, caption }: { label: string; value: string; caption?: string }): ReactElement {
  return (
    <Box sx={{ px: 2.5, py: 2, borderLeft: 1, borderColor: 'divider', minWidth: 140 }}>
      <Typography variant="overline" color="text.secondary" sx={{ display: 'block', lineHeight: 1.5 }}>
        {label}
      </Typography>
      <Typography sx={{ fontFamily: 'var(--font-mono)', fontSize: 20 }}>{value}</Typography>
      {caption ? (
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
          {caption}
        </Typography>
      ) : null}
    </Box>
  );
}

/** The card of a checks attempt: whether they passed with the bar, how many passed, failed and were skipped, the time in line and the time they ran. */
export function ChecksSummary({
  commands,
  preparedMs,
  now,
}: {
  commands: CheckCommandView[];
  /** The time in line for a check place, from the visit. */
  preparedMs: number | null | undefined;
  now: number;
}): ReactElement | null {
  if (commands.length === 0) {
    return null;
  }
  const counts = commandCounts(commands);
  const ranMs = commandsRanMs(commands, now);
  const failed = counts.failed > 0;
  const cells: ReactNode[] = [
    <Cell key="passed" label="Passed" value={String(counts.passed)} />,
    failed ? <Cell key="failed" label="Failed" value={String(counts.failed)} /> : null,
    <Cell
      key="skipped"
      label="Skipped"
      value={String(counts.skipped)}
      caption={counts.skipped > 0 ? SKIPPED_CAPTION : undefined}
    />,
    preparedMs !== null && preparedMs !== undefined ? (
      <Cell
        key="line"
        label="In line"
        value={duration(preparedMs)}
        caption={ranMs === null ? 'for a check place' : `for a check place, then ran ${duration(ranMs)}`}
      />
    ) : null,
  ];
  return (
    <FigureCard flush aria-label="Checks summary" sx={{ mt: 2, display: 'flex', flexWrap: 'wrap' }}>
      <Box sx={{ flex: '2 1 260px', px: 2.5, py: 2, minWidth: 0 }}>
        <Typography sx={{ display: 'flex', alignItems: 'center', gap: 1, fontWeight: 500 }}>
          {failed ? (
            <ErrorOutline sx={{ fontSize: 20, color: 'error.main' }} />
          ) : (
            <CheckCircleOutline sx={{ fontSize: 20, color: 'success.main' }} />
          )}
          {headline(counts, commands)}
        </Typography>
        <Box sx={{ mt: 1.5 }}>
          <Segments
            shape="bar"
            label="Checks"
            segments={[
              { key: 'passed', value: counts.passed, color: 'var(--chart-done)', label: 'passed' },
              { key: 'failed', value: counts.failed, color: 'var(--chart-failed)', label: 'failed' },
              { key: 'running', value: counts.running, color: 'var(--chart-active)', label: 'running' },
              { key: 'skipped', value: counts.skipped, color: 'var(--swarmloop-skipped)', label: 'skipped' },
            ]}
          />
        </Box>
      </Box>
      {cells}
    </FigureCard>
  );
}
