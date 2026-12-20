'use client';

import { useState, type ReactElement } from 'react';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import type { TaskEntry } from '@contract/api';
import { needsPerson } from '@contract/states/state-words';
import { orderTasks, taskGroup } from '@contract/steps/task-order';
import type { DecisionView } from '@contract/views/run-brief';
import { localTime } from '../../lib/format/format';

interface Group {
  taskId: string;
  title: string;
  decisions: DecisionView[];
}

/** The decisions grouped by subtask in the order of the Subtasks tab; the lines of no task of the run (the plan's own) come last. */
function groupDecisions(decisions: DecisionView[], tasks: TaskEntry[]): Group[] {
  const sorted = [...tasks].sort((a, b) => a.index - b.index);
  const { open, settled } = orderTasks(sorted, (task) =>
    taskGroup(task.status, task.run !== undefined && needsPerson(task.run.state, task.run.stateReason)),
  );
  const known = [...open, ...settled].map((task) => ({ taskId: task.id, title: task.title }));
  const unknown = decisions
    .filter((decision) => !known.some((task) => task.taskId === decision.taskId))
    .map((decision) => ({ taskId: decision.taskId, title: decision.task }));
  const rest = unknown.filter((task, index) => unknown.findIndex((other) => other.taskId === task.taskId) === index);
  return [...known, ...rest]
    .map((task) => ({ ...task, decisions: decisions.filter((decision) => decision.taskId === task.taskId) }))
    .filter((group) => group.decisions.length > 0);
}

function Decision({ decision }: { decision: DecisionView }): ReactElement {
  const [open, setOpen] = useState(false);
  return (
    <Box sx={{ display: 'grid', gridTemplateColumns: '56px minmax(0, 1fr)', gap: 1, py: 0.75 }}>
      <Typography variant="caption" color="text.secondary" sx={{ fontFamily: 'var(--font-mono)', pt: 0.25 }}>
        {decision.at === null ? '' : localTime(decision.at)}
      </Typography>
      <Box sx={{ minWidth: 0 }}>
        {decision.item === null ? null : (
          <Typography
            variant="caption"
            color="text.secondary"
            sx={{ fontFamily: 'var(--font-mono)', display: 'block' }}
          >
            {decision.item}
          </Typography>
        )}
        <ButtonBase
          aria-expanded={open}
          aria-label={open ? 'Show less of the decision' : 'Show the whole decision'}
          onClick={() => setOpen(!open)}
          sx={{ display: 'block', textAlign: 'left', width: '100%', borderRadius: 1, minHeight: 24 }}
        >
          <Typography
            variant="body2"
            sx={{
              overflowWrap: 'anywhere',
              whiteSpace: open ? 'pre-wrap' : undefined,
              ...(open
                ? {}
                : { display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }),
            }}
          >
            {decision.text}
          </Typography>
        </ButtonBase>
      </Box>
    </Box>
  );
}

/** What the plan and the subtasks agreed on for the other subtasks and the review, grouped by subtask. */
export function DecisionsPart({ decisions, tasks }: { decisions: DecisionView[]; tasks: TaskEntry[] }): ReactElement {
  const groups = groupDecisions(decisions, tasks);
  if (groups.length === 0) {
    return (
      <Typography color="text.secondary" sx={{ p: 2 }}>
        No decisions yet. The plan and the subtasks write them as they settle what the others rely on.
      </Typography>
    );
  }
  return (
    <Box sx={{ p: 2, minWidth: 0 }}>
      {groups.map((group) => (
        <Box
          component="section"
          key={group.taskId}
          aria-label={group.title}
          sx={{ py: 1.5, borderBottom: 1, borderColor: 'divider', '&:last-of-type': { borderBottom: 0 } }}
        >
          <Box sx={{ display: 'flex', justifyContent: 'space-between', gap: 2 }}>
            <Tooltip title={group.taskId} disableHoverListener={group.taskId === ''}>
              <Typography variant="subtitle2" component="h4" sx={{ fontWeight: 600 }}>
                {group.title}
              </Typography>
            </Tooltip>
            <Typography variant="caption" color="text.secondary" sx={{ fontFamily: 'var(--font-mono)' }}>
              {group.decisions.length}
            </Typography>
          </Box>
          {group.decisions.map((decision) => (
            <Decision key={`${decision.at}-${decision.item}-${decision.text}`} decision={decision} />
          ))}
        </Box>
      ))}
    </Box>
  );
}
