'use client';

import type { ReactElement } from 'react';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import type { StatsPage } from '@contract/views/stats';
import { hours, tickSpan, usd } from '../../format';
import { ChartCard } from '../card';

type Unit = StatsPage['tasks'];

/** A figure that is null reads as a dash: no unit of the period has it. */
function orDash<T>(value: T | null, show: (value: T) => string): string {
  return value === null ? '–' : show(value);
}

/** The rows of one kind of unit, in the order the table shows them. */
function figuresOf(unit: Unit, time: (ms: number) => string): [string, string][] {
  return [
    ['Finished', String(unit.finished)],
    ['In progress', String(unit.active)],
    ['Failed', String(unit.failed)],
    ['Average cost', orDash(unit.averageUsd, usd)],
    ['Median cost', orDash(unit.medianUsd, usd)],
    ['Median time', orDash(unit.medianMs, time)],
    ['Came back', String(unit.back)],
    ['Returns, median', orDash(unit.medianReturns, String)],
  ];
}

/** Tasks and epics side by side: how they finished, what they cost, how long they took and how often they came back. */
export function TasksAndEpics({ tasks, epics }: Pick<StatsPage, 'tasks' | 'epics'>): ReactElement {
  const taskRows = figuresOf(tasks, tickSpan);
  const epicRows = figuresOf(epics, hours);
  return (
    <ChartCard stacked title="Tasks and epics">
      <Table size="small" sx={{ '& td, & th': { borderColor: 'divider', px: 1 } }}>
        <TableHead>
          <TableRow>
            <TableCell />
            <TableCell align="right">Tasks</TableCell>
            <TableCell align="right">Epics</TableCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {taskRows.map(([label, task], index) => (
            <TableRow key={label}>
              <TableCell>{label}</TableCell>
              <TableCell align="right" sx={{ fontFamily: 'var(--font-mono)', fontVariantNumeric: 'tabular-nums' }}>
                {task}
              </TableCell>
              <TableCell align="right" sx={{ fontFamily: 'var(--font-mono)', fontVariantNumeric: 'tabular-nums' }}>
                {epicRows[index][1]}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </ChartCard>
  );
}
