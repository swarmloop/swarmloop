import { useState, type ReactElement } from 'react';
import type { Route } from 'next';
import Link from 'next/link';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import type { BacklogSubtaskView } from '@contract/backlog/backlog';
import { taskStateWord } from '@contract/states/state-words';
import { Segments } from '../../../components/ui/progress/segments';
import { localTime, money } from '../../../lib/format/format';
import { RunStateIcon } from '../../run';
import type { Task } from '../drag/milestone-groups';

/** 'N subtasks · M merged' as plain text, and the bar of the subtasks; a merged epic has no bar. */
export function EpicSummary({ task }: { task: Task }): ReactElement | null {
  const counts = task.subtaskCounts;
  if (counts === null) {
    return null;
  }
  return (
    <>
      <Typography component="span" variant="caption" color="text.secondary">
        {`${counts.total} subtasks · ${counts.merged} merged`}
      </Typography>
      {task.status === 'merged' ? null : (
        <Box sx={{ flexBasis: '100%', maxWidth: 360 }}>
          <Segments
            shape="bar"
            label="Subtasks"
            segments={[
              { key: 'merged', value: counts.merged, color: 'success.main', label: 'merged' },
              { key: 'running', value: counts.running, color: 'var(--chart-active)', label: 'running' },
              { key: 'waiting', value: counts.waiting, color: 'action.disabled', label: 'waiting' },
            ]}
          />
        </Box>
      )}
    </>
  );
}

function SubtaskLine({ subtask }: { subtask: BacklogSubtaskView }): ReactElement {
  const word = taskStateWord({ status: 'running', run: { state: subtask.state } }, localTime);
  return (
    <Box
      component="li"
      sx={{ listStyle: 'none', display: 'flex', alignItems: 'center', gap: 1, minWidth: 0, flexWrap: 'wrap', py: 0.5 }}
    >
      <RunStateIcon view={word} size={16} />
      <Box
        component={Link}
        href={`/runs/${subtask.runKey}` as Route}
        sx={{ color: 'inherit', fontSize: 14, textDecoration: 'none', overflowWrap: 'anywhere', minWidth: 0 }}
      >
        {subtask.title}
      </Box>
      <Typography component="span" variant="caption" sx={{ fontFamily: 'var(--font-mono)' }}>
        {money(subtask.usd)}
      </Typography>
    </Box>
  );
}

/** The subtasks of an opened epic: the open ones first, then '✓ N merged', which opens the merged ones. */
export function EpicSubtasks({ task }: { task: Task }): ReactElement {
  const [mergedOpen, setMergedOpen] = useState(false);
  const open = task.subtasks.filter((subtask) => subtask.state !== 'done');
  const merged = task.subtasks.filter((subtask) => subtask.state === 'done');
  return (
    <Box component="ul" sx={{ m: 0, pl: 5, flexBasis: '100%', minWidth: 0, position: 'relative', zIndex: 1 }}>
      {open.map((subtask) => (
        <SubtaskLine key={subtask.runKey} subtask={subtask} />
      ))}
      {merged.length > 0 ? (
        <>
          <Box component="li" sx={{ listStyle: 'none' }}>
            <Button size="small" aria-expanded={mergedOpen} onClick={() => setMergedOpen(!mergedOpen)}>
              {`✓ ${task.subtaskCounts?.merged ?? merged.length} merged`}
            </Button>
          </Box>
          {mergedOpen ? merged.map((subtask) => <SubtaskLine key={subtask.runKey} subtask={subtask} />) : null}
        </>
      ) : null}
    </Box>
  );
}
