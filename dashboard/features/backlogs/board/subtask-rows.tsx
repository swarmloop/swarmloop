import type { ReactElement } from 'react';
import type { Route } from 'next';
import Link from 'next/link';
import Box from '@mui/material/Box';
import { taskStateWord } from '@contract/states/state-words';
import type { BacklogSubtaskView } from '@contract/backlog/backlog';
import { localTime } from '../../../lib/format/format';
import { useSubtaskLines } from '../data/use-subtask-lines';
import { useCompactBoard } from './compact-layout';
import type { Task } from '../drag/milestone-groups';
import { CostCell, ROW_COLUMNS, ROW_GAP, ROW_PADDING, StateCell, TimeCell } from './task-cells';

function SubtaskRow({ subtask }: { subtask: BacklogSubtaskView }): ReactElement {
  const compact = useCompactBoard();
  const working = subtask.state === 'working';
  const word = taskStateWord({ status: 'running', run: { state: subtask.state } }, localTime);
  const title = (
    <Box
      component={Link}
      href={`/runs/${subtask.runKey}` as Route}
      sx={{ color: 'inherit', fontSize: 14, textDecoration: 'none', overflowWrap: 'anywhere' }}
    >
      {subtask.title}
    </Box>
  );
  const state = <StateCell word={word} step={subtask.step} progress={working ? null : undefined} />;
  return (
    <Box
      component="li"
      sx={{
        listStyle: 'none',
        minWidth: 0,
        px: `${ROW_PADDING}px`,
        py: 0.5,
        borderTop: 1,
        borderColor: 'divider',
        display: 'grid',
        alignItems: 'center',
        columnGap: `${ROW_GAP}px`,
        rowGap: 0.5,
        gridTemplateColumns: compact ? 'minmax(0, 1fr) auto' : ROW_COLUMNS,
      }}
    >
      {compact ? (
        <>
          <Box sx={{ pl: 3, minWidth: 0 }}>{title}</Box>
          {state}
          <Box sx={{ pl: 3, display: 'flex', gap: 1.5, gridColumn: '1 / -1' }}>
            <CostCell usd={subtask.usd} />
            <TimeCell elapsedMs={subtask.elapsedMs} etaMs={null} running={working} />
          </Box>
        </>
      ) : (
        <>
          <Box sx={{ gridColumn: '1 / 4' }} />
          <Box sx={{ pl: 3, minWidth: 0 }}>{title}</Box>
          {state}
          <Box sx={{ gridColumn: '6 / 8' }} />
          <CostCell usd={subtask.usd} />
          <TimeCell elapsedMs={subtask.elapsedMs} etaMs={null} running={working} />
          <Box />
        </>
      )}
    </Box>
  );
}

/** The subtasks of a split task, indented, with the columns of a task row and no drag handle. */
export function SubtaskRows({ name, task }: { name: string; task: Task }): ReactElement {
  const subtasks = useSubtaskLines(name, task.slug);
  if (subtasks === null) return <Box aria-busy="true" />;
  return (
    <Box component="ul" aria-label={`Subtasks of ${task.title}`} sx={{ m: 0, p: 0 }}>
      {subtasks.map((subtask) => (
        <SubtaskRow key={subtask.runKey} subtask={subtask} />
      ))}
    </Box>
  );
}
