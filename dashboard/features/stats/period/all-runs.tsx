'use client';

import type { ReactElement } from 'react';
import { useRouter } from 'next/navigation';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import TableSortLabel from '@mui/material/TableSortLabel';
import Typography from '@mui/material/Typography';
import type { StatsRows, StatsRowsQuery } from '@contract/views/stats';
import type { RunState } from '@contract/states/run-state';
import { STATE_WORDS } from '@contract/states/state-words';
import { localDay, localTime } from '../../../lib/format/format';
import { runPath } from '../../../lib/view-paths';
import { dayMonth, hourLabel, hours, longDayLabel, usd } from '../format';
import { ChartCard } from './card';

export type Sort = StatsRowsQuery['sort'];
export type Order = StatsRowsQuery['order'];

const SHOWN = 10;
/** The state each run status of the list reads as; a status not here is shown as it is. */
const STATE_OF: Record<string, RunState> = {
  running: 'working',
  stopped: 'stopped',
  failed: 'failed',
};
/**
 * The word a row shows under its title when it is not done: the state's word from the one list of state words. A row
 * carries no wait reason, so a waiting run reads the neutral `Waiting`, not the wait on a person.
 */
function statusWord(status: string): string {
  if (status === 'waiting') {
    return 'Waiting';
  }
  const state = STATE_OF[status];
  return state ? STATE_WORDS[state].word : status;
}
/** The columns a phone does not have room for: only Run and Cost show below `sm`. */
const WIDE = { display: { xs: 'none', sm: 'table-cell' } } as const;
const NUMBER = { fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' } as const;
const TOUCH = { minHeight: { xs: 40, md: 'auto' } } as const;

const COLUMNS: { label: string; sort?: Sort; wide?: boolean }[] = [
  { label: 'Run' },
  { label: 'Cost', sort: 'cost' },
  { label: 'Sent back', sort: 'sent-back', wide: true },
  { label: 'Edits through the shell', sort: 'edits-through-the-shell', wide: true },
  { label: 'Time', sort: 'time', wide: true },
  { label: 'Started', sort: 'started', wide: true },
];

/** The header of one column: a sort control when the column sorts, else its label. */
function Header({
  column,
  sort,
  order,
  onSort,
}: {
  column: (typeof COLUMNS)[number];
  sort: Sort;
  order: Order;
  onSort: (sort: Sort, order: Order) => void;
}): ReactElement {
  const key = column.sort;
  if (key === undefined) {
    return <>{column.label}</>;
  }
  const active = key === sort;
  return (
    <TableSortLabel
      active={active}
      direction={active && order === 'asc' ? 'asc' : 'desc'}
      sx={{ ...TOUCH, display: 'inline-flex', alignItems: 'center' }}
      onClick={() => onSort(key, active && order === 'desc' ? 'asc' : 'desc')}
    >
      {column.label}
    </TableSortLabel>
  );
}

export interface AllRunsProps {
  rows: StatsRows;
  unit: 'hour' | 'day';
  sort: Sort;
  order: Order;
  all: boolean;
  /** The day or hour a click on a chart picked, and the unit it picked. */
  picked: { key: string; unit: 'tasks' | 'epics' } | null;
  onSort: (sort: Sort, order: Order) => void;
  onShowAll: (all: boolean) => void;
  onBack: () => void;
}

/** The runs of the period, ten at first and all on a click, sortable by each column; a picked day or hour narrows them. */
export function AllRuns({
  rows,
  unit,
  sort,
  order,
  all,
  picked,
  onSort,
  onShowAll,
  onBack,
}: AllRunsProps): ReactElement {
  const router = useRouter();
  const shown = all ? rows.rows : rows.rows.slice(0, SHOWN);
  const max = Math.max(...shown.map((row) => row.usd), 1e-9);
  const noun = picked ? picked.unit : 'runs';
  const title =
    picked === null
      ? 'All runs'
      : `${picked.unit === 'epics' ? 'Epics' : 'Tasks'} started ${unit === 'day' ? longDayLabel(picked.key) : `at ${hourLabel(picked.key)}`}`;
  const empty = picked
    ? picked.unit === 'epics'
      ? 'No epic started then.'
      : 'No task started then.'
    : 'No run started in this period.';
  return (
    <ChartCard
      stacked
      title={title}
      action={
        picked ? (
          <Button size="small" onClick={onBack} sx={TOUCH}>
            Back to all runs
          </Button>
        ) : null
      }
    >
      <Typography variant="body2" color="text.secondary">
        Click a column to sort by it, a run to open it.
      </Typography>
      {rows.total === 0 ? (
        <Typography variant="body2" color="text.secondary">
          {empty}
        </Typography>
      ) : (
        <Box sx={{ overflowX: 'auto', mx: -1 }}>
          <Table size="small" sx={{ '& td, & th': { borderColor: 'divider', px: 1 } }}>
            <TableHead>
              <TableRow>
                {COLUMNS.map((column) => (
                  <TableCell
                    key={column.label}
                    align={column.label === 'Cost' || column.label === 'Run' ? 'left' : 'right'}
                    sx={column.wide ? WIDE : undefined}
                    sortDirection={column.sort === sort ? order : false}
                  >
                    <Header column={column} sort={sort} order={order} onSort={onSort} />
                  </TableCell>
                ))}
              </TableRow>
            </TableHead>
            <TableBody>
              {shown.map((row) => {
                const open = (): void => router.push(runPath(row.key));
                return (
                  <TableRow
                    key={row.key}
                    hover
                    tabIndex={0}
                    onClick={open}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        open();
                      }
                    }}
                    sx={{ cursor: 'pointer', '&:last-child td': { border: 0 } }}
                  >
                    <TableCell sx={{ maxWidth: 360 }}>
                      <Typography
                        sx={{ fontSize: 14, fontWeight: 500, color: 'primary.main', overflowWrap: 'anywhere' }}
                      >
                        {row.title}
                      </Typography>
                      {row.status !== 'done' ? (
                        <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
                          {statusWord(row.status)}
                        </Typography>
                      ) : null}
                    </TableCell>
                    <TableCell>
                      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                        <Box sx={{ flex: 1, height: 6, minWidth: 40, display: { xs: 'none', sm: 'block' } }}>
                          <Box
                            sx={{
                              width: `${(row.usd / max) * 100}%`,
                              height: '100%',
                              bgcolor: 'var(--chart-money)',
                              borderRadius: '0 3px 3px 0',
                            }}
                          />
                        </Box>
                        <Typography
                          sx={{
                            ...NUMBER,
                            fontFamily: 'var(--font-mono)',
                            fontSize: 13,
                            fontWeight: 600,
                            minWidth: 56,
                            textAlign: 'right',
                          }}
                        >
                          {usd(row.usd)}
                        </Typography>
                      </Box>
                    </TableCell>
                    <TableCell align="right" sx={{ ...WIDE, ...NUMBER }}>
                      {row.returns}
                    </TableCell>
                    <TableCell align="right" sx={{ ...WIDE, ...NUMBER }}>
                      {row.shellEdits}
                    </TableCell>
                    <TableCell align="right" sx={{ ...WIDE, ...NUMBER }}>
                      {row.ms > 0 ? hours(row.ms) : '–'}
                    </TableCell>
                    <TableCell align="right" sx={{ ...WIDE, whiteSpace: 'nowrap', color: 'text.secondary' }}>
                      {unit === 'day' ? dayMonth(localDay(new Date(row.createdAt))) : localTime(row.createdAt)}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
          {rows.total > SHOWN ? (
            <Box sx={{ px: 1, pt: 1 }}>
              <Button size="small" onClick={() => onShowAll(!all)} sx={TOUCH}>
                {all ? 'Show fewer' : `Show all ${rows.total} ${noun}`}
              </Button>
            </Box>
          ) : null}
        </Box>
      )}
    </ChartCard>
  );
}
