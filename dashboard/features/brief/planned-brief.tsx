'use client';

import { useState, type ReactElement } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import type { RunBrief } from '@contract/views/run-brief';
import { changeBacklogTask } from '../../lib/endpoints/backlog-endpoints';
import { when } from '../../lib/format/format';
import { MarkdownBody } from '../../components/ui/markdown-body';
import { useBacklog } from '../backlogs';
import { useSidePanel } from '../shell';
import { BriefEdit } from './edit';
import { descriptionDiff } from './description-diff';
import { useKeptChange } from './use-kept-change';

/** The reading width of the brief, about 80 characters a line. */
export const READING_WIDTH = '80ch';

/** The brief of a planned run: the task's description with Edit, and the planner's change with Keep and Undo. `reload` reads the brief again after a saved edit or an undo. */
export function PlannedBrief({
  runKey,
  brief,
  task,
  reload,
}: {
  runKey: string;
  brief: RunBrief;
  task: { backlog: string; slug: string };
  reload: () => void;
}): ReactElement {
  const { openPlanner } = useSidePanel();
  const { view, onView, error } = useBacklog(task.backlog);
  const [editing, setEditing] = useState(false);
  const change = brief.plannerChange;
  const { kept, keep } = useKeptChange(runKey, change?.at ?? null);
  if (editing && view) {
    return (
      <BriefEdit
        view={view}
        slug={task.slug}
        onView={onView}
        onDone={(saved) => {
          setEditing(false);
          if (saved) {
            reload();
            openPlanner({ backlog: task.backlog, about: task.slug });
          }
        }}
      />
    );
  }
  return (
    <>
      {error ? <Alert severity="error">{error}</Alert> : null}
      <Box sx={{ maxWidth: READING_WIDTH }}>
        <MarkdownBody text={brief.text} />
      </Box>
      <Box>
        <Button variant="outlined" disabled={!view} onClick={() => setEditing(true)} sx={{ minHeight: 40 }}>
          Edit
        </Button>
      </Box>
      {change && !kept && descriptionDiff(change.before, change.after).length > 0 ? (
        <PlannerChange
          change={change}
          onKeep={keep}
          onUndo={async () => {
            const current = view?.tasks.find((item) => item.slug === task.slug);
            if (!current) return;
            onView(
              await changeBacklogTask(task.backlog, task.slug, {
                description: change.before,
                expectedRevision: current.revision,
              }),
            );
            reload();
          }}
        />
      ) : null}
    </>
  );
}

function PlannerChange({
  change,
  onKeep,
  onUndo,
}: {
  change: { before: string; after: string; at: string };
  onKeep: () => void;
  onUndo: () => Promise<void>;
}): ReactElement {
  const [refusal, setRefusal] = useState('');
  return (
    <Box
      component="section"
      aria-label="The planner's change"
      sx={{ maxWidth: READING_WIDTH, display: 'grid', gap: 1 }}
    >
      <Typography variant="subtitle2">{`The planner changed this brief · ${when(change.at)}`}</Typography>
      <Box sx={{ fontFamily: 'var(--font-mono)', fontSize: 12, whiteSpace: 'pre-wrap' }}>
        {descriptionDiff(change.before, change.after).map((line, index) => (
          <Box
            // A line may repeat, and the diff is rebuilt whole, so its place is its key.
            key={index}
            data-kind={line.kind}
            sx={{ bgcolor: line.kind === 'added' ? 'success.light' : 'error.light', color: 'common.black', px: 1 }}
          >
            {`${line.kind === 'added' ? '+' : '−'} ${line.text}`}
          </Box>
        ))}
      </Box>
      {refusal !== '' ? (
        <Typography role="alert" variant="body2" color="error">
          {refusal}
        </Typography>
      ) : null}
      <Box sx={{ display: 'flex', gap: 1 }}>
        <Button variant="outlined" onClick={onKeep} sx={{ minHeight: 40 }}>
          Keep
        </Button>
        <Button
          variant="outlined"
          color="error"
          onClick={() => {
            setRefusal('');
            onUndo().catch((error: unknown) =>
              setRefusal(error instanceof Error ? error.message : 'The change was refused.'),
            );
          }}
          sx={{ minHeight: 40 }}
        >
          Undo
        </Button>
      </Box>
    </Box>
  );
}
