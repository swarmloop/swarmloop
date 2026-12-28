'use client';

import type { ReactElement } from 'react';
import Box from '@mui/material/Box';
import Divider from '@mui/material/Divider';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Typography from '@mui/material/Typography';
import type { StatsPage } from '@contract/views/stats';
import { ChartCard } from '../card';
import { reviewerWordOf } from '../names';
import { BarList, type BarRow } from './bar-list';

export type BackTab = 'who' | 'checks' | 'ci';

const TABS: { tab: BackTab; label: string }[] = [
  { tab: 'who', label: 'Who' },
  { tab: 'checks', label: 'Checks' },
  { tab: 'ci', label: 'CI jobs' },
];

const CAME_BACK = ['never', 'once', '2 times', '3 times', '4+ times'];
const COLUMN_HEIGHT = 72;

function countRows(items: { name: string; count: number }[]): BarRow[] {
  return items.map((item) => ({ name: item.name, value: item.count, label: String(item.count) }));
}

/** The rows, caption and empty text of the chosen tab: who sent work back, the checks, or the CI jobs. */
function tabOf(back: StatsPage['back'], tab: BackTab): { rows: BarRow[]; caption?: string; empty: string } {
  if (tab === 'checks') {
    return {
      rows: countRows(back.checks),
      caption: 'How many returns each check caused.',
      empty: 'No check sent work back in this period.',
    };
  }
  if (tab === 'ci') {
    return { rows: countRows(back.ci), empty: 'No CI job sent work back in this period.' };
  }
  return {
    rows: back.who.map((source) => ({
      name: source.kind === 'check' ? source.name : reviewerWordOf(source.name, source.retired),
      value: source.count,
      label: String(source.count),
      note: source.top ? `most by ${source.top.name}, ${source.top.count}` : undefined,
    })),
    caption: 'How many returns named each one. A return can name several.',
    empty: 'Nothing sent work back in this period.',
  };
}

/** How many times each run came back, as five columns; a zero is a thin line. */
function CameBack({ cameBack }: { cameBack: number[] }): ReactElement {
  if (cameBack.every((count) => count === 0)) {
    return (
      <Typography variant="body2" color="text.secondary">
        No run started in this period.
      </Typography>
    );
  }
  const largest = Math.max(...cameBack);
  return (
    <Box>
      <Box
        role="list"
        aria-label="How many times a run came back"
        sx={{ display: 'flex', alignItems: 'flex-end', gap: 1 }}
      >
        {CAME_BACK.map((label, index) => {
          const count = cameBack[index] ?? 0;
          return (
            <Box
              role="listitem"
              key={label}
              aria-label={`${label}: ${count}`}
              sx={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 0.5 }}
            >
              <Typography sx={{ fontFamily: 'var(--font-mono)', fontSize: 12, fontWeight: 600 }}>{count}</Typography>
              <Box
                sx={{
                  width: '100%',
                  height: count > 0 ? Math.max((count / largest) * COLUMN_HEIGHT, 3) : 2,
                  bgcolor: index === 0 ? 'var(--chart-done)' : 'var(--chart-returns)',
                  borderRadius: '4px 4px 0 0',
                }}
              />
              <Typography sx={{ fontSize: 11, color: 'text.secondary', textAlign: 'center' }}>{label}</Typography>
            </Box>
          );
        })}
      </Box>
    </Box>
  );
}

/** What sent work back, by who, by check or by CI job, and how many times a run came back. */
export function SendsBack({
  back,
  cameBack,
  tab,
  onTab,
}: {
  back: StatsPage['back'];
  cameBack: StatsPage['cameBack'];
  tab: BackTab;
  onTab: (tab: BackTab) => void;
}): ReactElement {
  const { rows, caption, empty } = tabOf(back, tab);
  const passed = back.ciPassedChecks;
  const sentence = `${passed} CI ${passed === 1 ? 'return' : 'returns'} came after every check had passed.`;
  return (
    <ChartCard
      title="What sends work back"
      action={
        <ToggleButtonGroup
          size="small"
          exclusive
          value={tab}
          onChange={(_, next: BackTab | null) => next && onTab(next)}
          aria-label="Group returns by"
        >
          {TABS.map((entry) => (
            <ToggleButton
              key={entry.tab}
              value={entry.tab}
              sx={{ px: 1.25, py: 0.25, minHeight: { xs: 40, md: 'auto' } }}
            >
              {entry.label}
            </ToggleButton>
          ))}
        </ToggleButtonGroup>
      }
    >
      <BarList rows={rows} color="var(--chart-returns)" empty={empty} />
      {caption ? (
        <Typography variant="body2" color="text.secondary">
          {caption}
        </Typography>
      ) : null}
      {tab === 'ci' ? <Typography variant="body2">{sentence}</Typography> : null}
      <Divider />
      <Typography variant="subtitle2" color="text.primary" sx={{ fontWeight: 600, mb: 1 }}>
        How many times a run came back
      </Typography>
      <CameBack cameBack={cameBack} />
    </ChartCard>
  );
}
