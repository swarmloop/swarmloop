'use client';

import { useState, type ReactElement } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import MenuItem from '@mui/material/MenuItem';
import Tab from '@mui/material/Tab';
import Tabs from '@mui/material/Tabs';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import type { BacklogTaskDetail, BacklogView } from '@contract/backlog/backlog';
import type { ChangeTaskBody } from '@contract/commands/backlog-actions';
import { addBacklogTasks, changeBacklogTask } from '../../../lib/endpoints/backlog-endpoints';
import { MarkdownBody } from '../../../components/ui/markdown-body';
import { TaskFiles } from './task-files';
import { taskSlug } from './task-slug';

type Task = BacklogView['tasks'][number];

const NONE = 'none';

/** The milestones a task may sit in: every one that is not accepted. */
export function openMilestones(view: BacklogView): BacklogView['milestones'] {
  return view.milestones.filter((item) => item.status !== 'accepted');
}

/** The files a person typed, one path per line: trimmed, with the empty lines left out. */
function filesOf(text: string): string[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');
}

/** The changed fields of an edit, only. */
function changes(
  task: Task,
  detail: BacklogTaskDetail,
  next: Required<Pick<ChangeTaskBody, 'title' | 'description' | 'repositories' | 'depends' | 'files' | 'milestone'>>,
): ChangeTaskBody {
  const body: ChangeTaskBody = {};
  if (next.title !== task.title) body.title = next.title;
  if (next.description !== detail.description) body.description = next.description;
  if (next.repositories.join('\n') !== task.repositories.join('\n')) body.repositories = next.repositories;
  if (next.depends.join('\n') !== task.depends.join('\n')) body.depends = next.depends;
  if (next.files.join('\n') !== task.files.join('\n')) body.files = next.files;
  if (next.milestone !== task.milestone) body.milestone = next.milestone;
  return body;
}

/** The task editor's fields with their Save and Cancel bar; Edit (a task is given) and + Task (only a preset milestone) both use it. */
export function TaskEditorForm({
  view,
  task,
  detail,
  milestone,
  owner = false,
  onView,
  onDone,
}: {
  view: BacklogView;
  task?: Task;
  /** The description and revision of `task`, read when it opened; given with `task`. */
  detail?: BacklogTaskDetail;
  milestone: number | null;
  /** Whether the person owns the backlog: the owner adds and removes a task's files while it has no run. */
  owner?: boolean;
  onView: (view: BacklogView) => void;
  onDone: () => void;
}): ReactElement {
  // The task as the dialog opened with: the form, the diff and the revision all stay on it while the view reloads.
  const [opened] = useState(task);
  const [openedDetail] = useState(detail);
  const [title, setTitle] = useState(task?.title ?? '');
  const [description, setDescription] = useState(detail?.description ?? '');
  const [preview, setPreview] = useState(false);
  const [repositories, setRepositories] = useState<string[]>(task?.repositories ?? view.repositories);
  const [depends, setDepends] = useState<string[]>(task?.depends ?? []);
  const [filesText, setFilesText] = useState((task?.files ?? []).join('\n'));
  const [target, setTarget] = useState<number | null>(task ? task.milestone : milestone);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState('');
  const others = view.tasks.filter((item) => item.slug !== task?.slug);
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
      onView(
        opened && openedDetail
          ? await changeBacklogTask(view.name, opened.slug, {
              ...changes(opened, openedDetail, next),
              expectedRevision: openedDetail.revision,
            })
          : await addBacklogTasks(view.name, [
              {
                id: taskSlug(
                  next.title,
                  view.tasks.map((item) => item.slug),
                ),
                ...next,
              },
            ]),
      );
      onDone();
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
      <TextField
        select
        label="Milestone"
        size="small"
        value={target === null ? NONE : String(target)}
        onChange={(event) => setTarget(event.target.value === NONE ? null : Number(event.target.value))}
      >
        <MenuItem value={NONE}>Backlog items</MenuItem>
        {openMilestones(view).map((item) => (
          <MenuItem key={item.number} value={String(item.number)}>
            {`M${item.number} · ${item.title}`}
          </MenuItem>
        ))}
      </TextField>
      {task ? (
        <Box sx={{ display: 'grid', gap: 1 }}>
          {task.note !== '' ? (
            <Typography variant="caption" color="text.secondary">
              {task.note}
            </Typography>
          ) : null}
          <TaskFiles view={view} task={task} owner={owner} onView={onView} />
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
        <Button variant="contained" disabled={busy || title.trim() === ''} onClick={() => void save()}>
          Save
        </Button>
      </Box>
    </Box>
  );
}
