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

const COLUMNS = ['', '', 'Title', 'Backlog', 'Outcome', 'Time', 'Cost', 'Ended', ''];

function ColumnNames(): ReactElement {
  return (
    <Box
      aria-hidden="true"
      data-testid="column-names"
      sx={{ display: 'grid', gridTemplateColumns: ROW_COLUMNS, columnGap: 1, px: 1, py: 0.5, color: 'text.secondary' }}
    >
      {COLUMNS.map((name, index) => (
        <Typography key={index} variant="caption">
          {name}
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
      {phone ? null : <ColumnNames />}
      {days.map((day) => (
        <Box key={day.label} component="section" aria-label={day.label}>
          <Typography variant="overline" color="text.secondary" component="h2" sx={{ px: 1 }}>
            {day.label}
          </Typography>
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
                  onOpen={onOpen}
                  onRemove={onRemove}
                />
              ) : (
                <RunRow key={run.key} run={run} selected={false} now={now} onOpen={onOpen} onRemove={onRemove} />
              );
            })}
          </List>
        </Box>
      ))}
    </Box>
  );
}
