'use client';

import type { ReactElement } from 'react';
import Box from '@mui/material/Box';
import List from '@mui/material/List';
import Typography from '@mui/material/Typography';
import type { RunSummary } from '@contract/api';
import { nested } from '@contract/views/run-list';
import { usePhone } from '../../../lib/appearance/use-phone';
import { EpicGroup } from '../epics/epic-group';
import { isEpicRow } from '../epics/epic-tasks';
import { RunRow } from '../rows/run-row';
import { byDay } from '../run-days';
import { ROW_COLUMNS, RunTableGroup } from './table-rows';

const COLUMNS = [
  { name: '' },
  { name: '' },
  { name: 'Run' },
  { name: 'Backlog' },
  { name: 'Outcome' },
  { name: 'Time', right: true },
  { name: 'Cost', right: true },
  { name: 'Ended', right: true },
  { name: '' },
] as const;

/** The names of the columns, repeated under the label of each day. */
function ColumnNames(): ReactElement {
  return (
    <Box
      aria-hidden="true"
      data-testid="column-names"
      sx={{ display: 'grid', gridTemplateColumns: ROW_COLUMNS, columnGap: 1.5, px: 2.5, py: 1, color: 'text.secondary' }}
    >
      {COLUMNS.map((column, index) => (
        <Typography
          key={index}
          variant="caption"
          sx={{ textTransform: 'uppercase', letterSpacing: '0.08em', textAlign: 'right' in column ? 'right' : 'left' }}
        >
          {column.name}
        </Typography>
      ))}
    </Box>
  );
}

/**
 * The runs of a page by the day they ended: a table with a row per run from the md breakpoint up, and the run
 * list's rows below it. Every figure is the server's.
 */
export function RunsTable({
  runs,
  now,
  onOpen,
  onRemove,
}: {
  runs: RunSummary[];
  now: number;
  onOpen: (key: string) => void;
  onRemove: (run: RunSummary) => void;
}): ReactElement {
  const phone = usePhone();
  const { tops, children } = nested(runs);
  const days = byDay(tops, now, (run) => run.endedAt ?? run.updatedAt);
  return (
    <Box>
      {days.map((day) => (
        <Box key={day.label} component="section" aria-label={day.label}>
          <Typography
            variant="overline"
            color="text.secondary"
            component="h2"
            sx={{ display: 'block', px: 2.5, py: 0.75, lineHeight: 2, bgcolor: 'action.hover' }}
          >
            {day.label}
          </Typography>
          {phone ? null : <ColumnNames />}
          <List disablePadding>
            {day.runs.map((run) => {
              const tasks = children.get(run.key) ?? [];
              if (!phone) {
                return <RunTableGroup key={run.key} run={run} tasks={tasks} onOpen={onOpen} onRemove={onRemove} />;
              }
              return isEpicRow(run, tasks) ? (
                <EpicGroup
                  key={run.key}
                  run={run}
                  tasks={tasks}
                  selected=""
                  now={now}
                  backlog={null}
                  onOpen={onOpen}
                  onRemove={onRemove}
                />
              ) : (
                <RunRow key={run.key} run={run} selected={false} now={now} backlog={null} onOpen={onOpen} onRemove={onRemove} />
              );
            })}
          </List>
        </Box>
      ))}
    </Box>
  );
}
