'use client';

import { useState, type ReactElement } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import type { BacklogSubtaskView } from '@contract/backlog/backlog';
import { taskStateWord } from '@contract/states/state-words';
import { orderTasks, taskGroup } from '@contract/steps/task-order';
import { SubtaskRow } from '../../../components/ui/rows/subtask-row';
import { Segments } from '../../../components/ui/progress/segments';
import { localTime, money } from '../../../lib/format/format';
import { RunStateIcon } from '../../../components/ui/status/state-icon';
import { useSubtaskLines } from '../data/use-subtask-lines';
import type { Task } from '../drag/milestone-groups';

/** 'N subtasks · M merged' as plain words, for the caption of an epic's row. */
export function EpicCount({ task }: { task: Task }): ReactElement | null {
  const counts = task.subtaskCounts;
  return counts === null ? null : <>{`${counts.total} subtasks · ${counts.merged} merged`}</>;
}

/** The bar of an epic's subtasks, under the title; a merged epic has none. */
export function EpicBar({ task }: { task: Task }): ReactElement | null {
  const counts = task.subtaskCounts;
  if (counts === null || task.status === 'merged') {
    return null;
  }
  return (
    <Segments
      shape="bar"
      label="Subtasks"
      segments={[
        { key: 'merged', value: counts.merged, color: 'success.main', label: 'merged' },
        { key: 'running', value: counts.running, color: 'var(--chart-active)', label: 'running' },
        { key: 'waiting', value: counts.waiting, color: 'action.disabled', label: 'waiting' },
      ]}
    />
  );
}

function SubtaskLine({ subtask }: { subtask: BacklogSubtaskView }): ReactElement {
  const word = taskStateWord({ status: 'running', run: { state: subtask.state } }, localTime);
  return (
    <SubtaskRow
      title={subtask.title}
      href={`/runs/${subtask.runKey}`}
      icon={<RunStateIcon view={word} size={16} />}
      money={money(subtask.usd)}
    />
  );
}

/** The subtasks of an opened epic, read when it opens. */
export function EpicSubtasks({ name, slug }: { name: string; slug: string }): ReactElement {
  const subtasks = useSubtaskLines(name, slug);
  return subtasks === null ? <Box aria-busy="true" /> : <SubtaskList subtasks={subtasks} />;
}

/** The subtask lines as the run list orders them: a person first, then running, then waiting, then '✓ N merged'. */
function SubtaskList({ subtasks }: { subtasks: BacklogSubtaskView[] }): ReactElement {
  const [settledOpen, setSettledOpen] = useState(false);
  const { open, settled } = orderTasks(subtasks, (subtask) => taskGroup(subtask.status));
  const skipped = settled.filter((subtask) => subtask.status === 'skipped').length;
  const merged = settled.length - skipped;
  return (
    <Box component="ul" sx={{ m: 0, p: 0, minWidth: 0 }}>
      {open.map((subtask) => (
        <SubtaskLine key={subtask.runKey} subtask={subtask} />
      ))}
      {settled.length > 0 ? (
        <>
          <Box component="li" sx={{ listStyle: 'none' }}>
            <Button size="small" aria-expanded={settledOpen} onClick={() => setSettledOpen(!settledOpen)}>
              {`✓ ${merged} merged${skipped > 0 ? ` · ${skipped} skipped` : ''}`}
            </Button>
          </Box>
          {settledOpen ? settled.map((subtask) => <SubtaskLine key={subtask.runKey} subtask={subtask} />) : null}
        </>
      ) : null}
    </Box>
  );
}
