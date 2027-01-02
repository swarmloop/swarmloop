'use client';

import { useState, type ReactElement } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import MenuItem from '@mui/material/MenuItem';
import Tab from '@mui/material/Tab';
import Tabs from '@mui/material/Tabs';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import type { BacklogTaskDetail, BacklogTaskName, BacklogView } from '@contract/backlog/backlog';
import type { BacklogItemsPart } from '@contract/backlog/chat';
import { MarkdownBody } from '../../../components/ui/markdown-body';
import { MilestoneSelect } from './milestone-select';
import { TaskFiles } from './task-files';
import { saveTask } from './save-task';
import { useTaskRevision } from './use-task-revision';
import { useAttachments } from '../../../components/composer/use-attachments';

type Task = BacklogView['tasks'][number];

/** The milestones a task may sit in: every one that is not accepted. */
export function openMilestones<T extends { status: string }>(view: { milestones: T[] }): T[] {
  return view.milestones.filter((item) => item.status !== 'accepted');
}

/**
 * Whether Save is off: while the dialog writes, while a file uploads or a finished file is not yet saved (so the dialog
 * never closes without it), and while the title is empty.
 */
function saveBlocked({
  busy,
  writing,
  title,
  uploads,
}: {
  busy: boolean;
  writing: boolean;
  title: string;
  uploads: ReturnType<typeof useAttachments>;
}): boolean {
  return busy || writing || uploads.busy || uploads.files.length > 0 || title.trim() === '';
}

/** The files a person typed, one path per line: trimmed, with the empty lines left out. */
function filesOf(text: string): string[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');
}

/** The task editor's fields with their Save and Cancel bar; Edit (a task is given) and + Task (only a preset milestone) both use it. */
export function TaskEditorForm({
  view,
  task,
  detail,
  names,
  milestone,
  owner = false,
  onItems,
  onDone,
  onUnchanged,
}: {
  view: BacklogView;
  task?: Task;
  /** The description, files and revision of `task`, read when it opened; given with `task`. */
  detail?: BacklogTaskDetail;
  /** Every task of the backlog by name, read when the editor opened: the Dependencies menu and the ids a new task must not repeat. */
  names: readonly BacklogTaskName[];
  milestone: number | null;
  /** Whether the person owns the backlog: the owner adds and removes a task's files while it has no run. */
  owner?: boolean;
  onItems: (items: BacklogItemsPart) => void;
  onDone: () => void;
  /** The caller's choice for a Save of a task with no field changed: when given, Save calls it and writes nothing. */
  onUnchanged?: () => void;
}): ReactElement {
  // The task as the dialog opened with: the form, the diff and the revision all stay on it while the view reloads.
  const [opened] = useState(task);
  const [openedDetail] = useState(detail);
  const [title, setTitle] = useState(task?.title ?? '');
  const [description, setDescription] = useState(detail?.description ?? '');
  const [preview, setPreview] = useState(false);
  const [repositories, setRepositories] = useState<string[]>(task?.repositories ?? view.repositories);
  const [depends, setDepends] = useState<string[]>(task?.depends ?? []);
  const [filesText, setFilesText] = useState((detail?.files ?? []).join('\n'));
  const [target, setTarget] = useState<number | null>(task ? task.milestone : milestone);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState('');
  const { writing, change } = useTaskRevision(view.name, opened, openedDetail, onItems);
  const uploads = useAttachments();
  const others = names.filter((item) => item.slug !== task?.slug);
  const save = async (): Promise<void> => {
    setBusy(true);
    setRefusal('');
    try {
      const next = {
        title: title.trim(),
        description,
        repositories,
        depends,
        files: filesOf(filesText),
        milestone: target,
      };
      const written = await saveTask({ view, names, opened, detail: openedDetail, next, change, onItems, onUnchanged });
      if (written) {
        onDone();
      }
    } catch (error) {
      setRefusal(error instanceof Error ? error.message : 'The task was refused.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Box sx={{ display: 'grid', gap: 2 }}>
      <TextField
        label="Title"
        size="small"
        value={title}
        onChange={(event) => setTitle(event.target.value)}
        sx={{ mt: 1 }}
      />
      <Box>
        <Tabs value={preview ? 1 : 0} onChange={(_event, value: number) => setPreview(value === 1)}>
          <Tab label="Write" />
          <Tab label="Preview" />
        </Tabs>
        {preview ? (
          <MarkdownBody text={description} />
        ) : (
          <TextField
            label="Description"
            multiline
            minRows={4}
            fullWidth
            size="small"
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            sx={{ mt: 1 }}
          />
        )}
      </Box>
      <TextField
        select
        label="Repositories"
        size="small"
        value={repositories}
        slotProps={{ select: { multiple: true } }}
        onChange={(event) => setRepositories(event.target.value as unknown as string[])}
      >
        {view.repositories.map((name) => (
          <MenuItem key={name} value={name}>
            {name}
          </MenuItem>
        ))}
      </TextField>
      <TextField
        select
        label="Dependencies"
        size="small"
        value={depends}
        slotProps={{ select: { multiple: true } }}
        onChange={(event) => setDepends(event.target.value as unknown as string[])}
      >
        {others.map((item) => (
          <MenuItem key={item.slug} value={item.slug}>
            {item.title}
          </MenuItem>
        ))}
      </TextField>
      <TextField
        label="Files"
        helperText="Every file the task changes, docs included, one path per line"
        multiline
        minRows={2}
        size="small"
        value={filesText}
        onChange={(event) => setFilesText(event.target.value)}
      />
      <MilestoneSelect milestones={openMilestones(view)} value={target} onChange={setTarget} />
      {task ? (
        <Box sx={{ display: 'grid', gap: 1 }}>
          {task.note !== '' ? (
            <Typography variant="caption" color="text.secondary">
              {task.note}
            </Typography>
          ) : null}
          <TaskFiles task={task} owner={owner} change={change} writing={writing} uploads={uploads} />
        </Box>
      ) : null}
      {refusal !== '' ? (
        <Typography role="alert" variant="body2" color="error">
          {refusal}
        </Typography>
      ) : null}
      <Box sx={{ display: 'flex', justifyContent: 'flex-end', gap: 1 }}>
        <Button onClick={onDone} disabled={busy}>
          Cancel
        </Button>
        <Button
          variant="contained"
          disabled={saveBlocked({ busy, writing, title, uploads })}
          onClick={() => void save()}
        >
          Save
        </Button>
      </Box>
    </Box>
  );
}
