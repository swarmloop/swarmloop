'use client';

import type { ReactElement } from 'react';
import { useState } from 'react';
import Box from '@mui/material/Box';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import type { StatsCiReturns, StatsReason, StatsShare, StatsView } from '@contract/api';
import { useViewUrl } from '../../../lib/view-url';
import { BarList, type BarRow } from '../charts/bar-list';
import { CHART, ChartCard, MONO } from '../charts/chart-parts';
import { big, percent, returnsByKind, usd } from '../format';

type By = 'steps' | 'models' | 'efforts' | 'agents';

const BY: { by: By; label: string; unit: string }[] = [
  { by: 'steps', label: 'Step', unit: 'visits' },
  { by: 'models', label: 'Model', unit: 'calls' },
  { by: 'efforts', label: 'Effort', unit: 'visits' },
  { by: 'agents', label: 'Agent', unit: 'runs' },
];

function shareRows(shares: StatsShare[], total: number, unit: string): BarRow[] {
  return shares.map((share) => ({
    name: share.name,
    value: share.usd,
    label: usd(share.usd),
    detail: `${percent(share.usd, total)} of spend · ${share.count} ${unit} · ${big(share.tokens)} tokens`,
  }));
}

/** Where the dollars went: by step, by model, by effort, or by agent. */
export function MoneyBreakdown({ stats }: { stats: StatsView }): ReactElement {
  const { words, go } = useViewUrl();
  const by = BY.find((entry) => entry.by === words.get('spend'))?.by ?? 'steps';
  const unit = BY.find((entry) => entry.by === by)?.unit ?? '';
  const rows = shareRows(stats[by], stats.totals.usd, unit);
  return (
    <ChartCard
      title="Where the money goes"
      headline={rows[0] ? `${rows[0].name}` : usd(0)}
      note={
        rows[0] ? `${percent(stats[by][0].usd, stats.totals.usd)} of ${usd(stats.totals.usd)}` : 'nothing spent yet'
      }
      action={
        <ToggleButtonGroup
          size="small"
          exclusive
          value={by}
          onChange={(_, next: By | null) => next && go({ words: { spend: next } })}
          aria-label="Group spend by"
        >
          {BY.map((entry) => (
            <ToggleButton key={entry.by} value={entry.by} sx={{ px: 1.25, py: 0.25 }}>
              {entry.label}
            </ToggleButton>
          ))}
        </ToggleButtonGroup>
      }
    >
      <BarList
        rows={rows}
        color={CHART.money}
        empty="No agent has spent anything in this range."
        other={(rest) => {
          const value = rest.reduce((sum, row) => sum + row.value, 0);
          return {
            name: `${rest.length} more`,
            value,
            label: usd(value),
            detail: rest.map((row) => row.name).join(', '),
          };
        }}
      />
    </ChartCard>
  );
}

const REASON_NAMES: Record<string, string> = { pipeline: 'CI pipeline' };

function reasonDetail(reason: StatsReason): string {
  if (reason.name === 'pipeline') {
    return `${reason.returns} times CI failed and the work went back`;
  }
  if (reason.name === 'checks') {
    return `${reason.returns} times the required checks failed and the work went back`;
  }
  return `${reason.returns} times the ${reason.name} reviewer sent the work back`;
}

/** CI returns by whether the checks of the same content had passed; for the ones they had, the jobs to cover with a check. */
function CiOnly({ ci }: { ci: StatsCiReturns }): ReactElement | null {
  const [open, setOpen] = useState(false);
  if (ci.only + ci.withChecks === 0) {
    return null;
  }
  return (
    <Box>
      <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 0.5 }}>
        CI returns
      </Typography>
      <Typography
        component={ci.jobs.length > 0 ? 'button' : 'p'}
        aria-expanded={ci.jobs.length > 0 ? open : undefined}
        onClick={ci.jobs.length > 0 ? () => setOpen((now) => !now) : undefined}
        sx={{
          fontSize: 13,
          m: 0,
          p: 0,
          border: 0,
          bgcolor: 'transparent',
          color: 'inherit',
          font: 'inherit',
          textAlign: 'left',
          cursor: ci.jobs.length > 0 ? 'pointer' : undefined,
        }}
      >
        CI only: {ci.only} · CI and checks: {ci.withChecks}
      </Typography>
      {open && ci.jobs.length > 0 ? (
        <Box component="ul" aria-label="CI-only jobs" sx={{ m: 0, mt: 0.5, pl: 2.5, fontSize: 12.5 }}>
          {ci.jobs.map((job) => (
            <li key={job.name}>
              <Box component="span" sx={{ fontFamily: MONO }}>
                {job.name}
              </Box>{' '}
              {job.returns} {job.returns === 1 ? 'time' : 'times'}, no check covers it
            </li>
          ))}
        </Box>
      ) : null}
    </Box>
  );
}

/** Who sent work back, and how many times each run went back. */
export function Returns({ stats }: { stats: StatsView }): ReactElement {
  const { totals } = stats;
  const returns = totals.returnsByKind.reduce((sum, { returns: count }) => sum + count, 0);
  const { ciReturns } = stats;
  const rows: BarRow[] = stats.reasons.map((reason) => ({
    name: REASON_NAMES[reason.name] ?? reason.name,
    value: reason.returns,
    label: String(reason.returns),
    detail: reasonDetail(reason),
    parts: reason.commands?.map((command) => ({ name: command.name, label: String(command.returns) })),
  }));
  const maxRuns = Math.max(...stats.returnsPerRun.map((bucket) => bucket.runs), 1);
  return (
    <Box id="returns" sx={{ height: '100%', minWidth: 0 }}>
      <ChartCard
        title="Why work came back"
        headline={`${returns} ${returns === 1 ? 'return' : 'returns'}`}
        note={`${returnsByKind(totals.returnsByKind, ' · ')} · ${percent(totals.firstPass, totals.done)} of done runs passed first time`}
      >
        <Box
          sx={{
            display: 'grid',
            gridTemplateColumns: { xs: 'minmax(0, 1fr)', sm: 'minmax(0, 1fr) 172px' },
            gap: 3,
            alignItems: 'start',
          }}
        >
          <BarList
            rows={rows}
            color={CHART.returns}
            empty="Nothing came back in this range."
            other={(rest) => {
              const value = rest.reduce((sum, row) => sum + row.value, 0);
              return {
                name: `${rest.length} more`,
                value,
                label: String(value),
                detail: rest.map((row) => row.name).join(', '),
              };
            }}
          />
          <Box>
            <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 1 }}>
              Returns per run
            </Typography>
            <Box
              sx={{ display: 'flex', alignItems: 'flex-end', gap: 1, height: 110 }}
              role="list"
              aria-label="Returns per run"
            >
              {stats.returnsPerRun.map((bucket) => (
                <Tooltip
                  key={bucket.returns}
                  title={`${bucket.runs} ${bucket.runs === 1 ? 'run' : 'runs'} went back ${bucket.returns === '1' ? 'once' : `${bucket.returns} times`}`}
                  placement="top"
                  arrow
                  disableInteractive
                >
                  <Box
                    role="listitem"
                    tabIndex={0}
                    aria-label={`${bucket.returns} returns: ${bucket.runs} runs`}
                    sx={{
                      flex: 1,
                      height: '100%',
                      display: 'flex',
                      flexDirection: 'column',
                      justifyContent: 'flex-end',
                      alignItems: 'center',
                      gap: 0.5,
                      outline: 'none',
                      '&:hover .col, &:focus-visible .col': { filter: 'brightness(1.12)' },
                    }}
                  >
                    <Typography sx={{ fontSize: 11, fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>
                      {bucket.runs}
                    </Typography>
                    <Box
                      className="col"
                      sx={{
                        width: '100%',
                        height: `${(bucket.runs / maxRuns) * 72}px`,
                        minHeight: bucket.runs > 0 ? 3 : 0,
                        bgcolor: bucket.returns === '0' ? CHART.done : CHART.returns,
                        borderRadius: '4px 4px 0 0',
                      }}
                    />
                    <Typography sx={{ fontSize: 11, color: 'text.secondary' }}>{bucket.returns}</Typography>
                  </Box>
                </Tooltip>
              ))}
            </Box>
          </Box>
        </Box>
        <Box sx={{ mt: 2 }}>
          <CiOnly ci={ciReturns} />
        </Box>
      </ChartCard>
    </Box>
  );
}
