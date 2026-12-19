'use client';

import { useState, type ReactElement } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import type { FlowView } from '@contract/api';
import type { LiveBacklog } from '@contract/backlog/chat';
import { changeBacklogTask } from '../../lib/endpoints/backlog-endpoints';
import { getFlow } from '../../lib/endpoints/endpoints';
import { when } from '../../lib/format/format';
import { MarkdownBody } from '../../components/ui/markdown-body';
import { useAppliedQuery, useBacklog } from '../backlogs';
import { SidePanelSlot, useSidePanel } from '../shell';
import { BriefEdit } from './edit';
import { descriptionDiff } from './description-diff';
import { useKeptChange } from './use-kept-change';

/** The reading width of the brief, about 80 characters a line. */
const READING_WIDTH = '80ch';

/** Registers the brief in the side panel's slot. */
export function BriefPanel(): ReactElement {
  return (
    <SidePanelSlot
      kind="brief"
      render={(panel) => (panel.kind === 'brief' ? <BriefContent runKey={panel.runKey} /> : null)}
    />
  );
}

/** The page of a run after a backlog event: the run's own brief when the event carries it, else its task's new revision. */
function briefAfter(flow: FlowView, entry: LiveBacklog): FlowView {
  const { task } = flow.brief;
  if (task === null || task.backlog !== entry.backlog || !entry.items) return flow;
  const sent = entry.items.briefs[flow.key];
  const row = entry.items.tasks.changed.find((item) => item.slug === task.slug);
  if (sent) return { ...flow, brief: sent };
  return row ? { ...flow, brief: { ...flow.brief, task: { ...task, revision: row.revision } } } : flow;
}

/** The body of the brief: the run's brief read afresh, with its Edit, Keep and Undo. */
export function BriefContent({ runKey }: { runKey: string }): ReactElement {
  const client = useQueryClient();
  const query = useAppliedQuery<FlowView>({
    key: ['brief-flow', runKey],
    load: () => getFlow(runKey),
    apply: briefAfter,
    heeds: () => true,
  });
  if (query.error) {
    return <Alert severity="error">{query.error.message}</Alert>;
  }
  if (!query.data) {
    return <Box aria-busy="true" sx={{ p: 2 }} />;
  }
  const reload = (): void => void client.invalidateQueries({ queryKey: ['brief-flow', runKey] });
  return <Brief flow={query.data} reload={reload} />;
}

function Brief({ flow, reload }: { flow: FlowView; reload: () => void }): ReactElement {
  const { brief } = flow;
  return (
    <Box sx={{ p: 2, minWidth: 0, display: 'grid', gap: 2, alignContent: 'start' }}>
      <Typography variant="h6" component="h3" noWrap>
        {flow.title}
      </Typography>
      {brief.planned && brief.task ? (
        <PlannedBrief flow={flow} task={brief.task} reload={reload} />
      ) : (
        <Box sx={{ maxWidth: READING_WIDTH }}>
          <MarkdownBody text={brief.text} />
        </Box>
      )}
      {brief.instructions.length > 0 ? (
        <Box
          component="section"
          aria-label="Later instructions"
          sx={{ maxWidth: READING_WIDTH, display: 'grid', gap: 1.5 }}
        >
          <Typography variant="subtitle2">Later instructions</Typography>
          {brief.instructions.map((instruction) => (
            <Box key={`${instruction.at}-${instruction.text}`}>
              <Typography variant="caption" color="text.secondary">
                {instruction.by === null ? when(instruction.at) : `${when(instruction.at)} · ${instruction.by}`}
              </Typography>
              <MarkdownBody text={instruction.text} />
            </Box>
          ))}
        </Box>
      ) : null}
    </Box>
  );
}

/** The brief of a planned run: the task's description with Edit, and the planner's change with Keep and Undo. */
function PlannedBrief({
  flow,
  task,
  reload,
}: {
  flow: FlowView;
  task: { backlog: string; slug: string };
  reload: () => void;
}): ReactElement {
  const { openPlanner } = useSidePanel();
  const { view, onView, error } = useBacklog(task.backlog);
  const [editing, setEditing] = useState(false);
  const change = flow.brief.plannerChange;
  const { kept, keep } = useKeptChange(flow.key, change?.at ?? null);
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
        <MarkdownBody text={flow.brief.text} />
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
