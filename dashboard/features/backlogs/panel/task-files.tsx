'use client';

import { type ChangeEvent, type ReactElement, useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import type { BacklogView } from '@contract/backlog/backlog';
import { AttachedFiles } from '../../../components/images/attached-files';
import { useAttachments } from '../../../components/composer/use-attachments';
import { changeBacklogTask } from '../../../lib/endpoints/backlog-endpoints';

type Task = BacklogView['tasks'][number];

/**
 * The files of a task: its pictures and other files, as in a chat. While the task has no run, its owner adds files
 * and removes them; each change sends the whole list of file ids the task keeps, as the list replaces the old one.
 */
export function TaskFiles({
  view,
  task,
  owner,
  onView,
}: {
  view: BacklogView;
  task: Task;
  owner: boolean;
  onView: (view: BacklogView) => void;
}): ReactElement | null {
  const { files: uploaded, busy, problem, add, remove } = useAttachments();
  const [saving, setSaving] = useState(false);
  const [refusal, setRefusal] = useState('');
  const editable = owner && task.runKey === null;
  const kept = task.attachments.map((file) => file.id);

  const save = async (ids: string[]): Promise<void> => {
    setSaving(true);
    setRefusal('');
    try {
      onView(await changeBacklogTask(view.name, task.slug, { attachments: ids }));
    } catch (error) {
      setRefusal(error instanceof Error ? error.message : 'The files were not saved.');
    } finally {
      setSaving(false);
    }
  };

  useEffect(() => {
    if (busy || uploaded.length === 0) {
      return;
    }
    uploaded.forEach((file) => remove(file.id));
    void save([...kept, ...uploaded.map((file) => file.id)]);
    // Only a finished upload saves; the list it extends is the one the task has at that moment.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [busy, uploaded]);

  if (task.attachments.length === 0 && !editable) {
    return null;
  }
  const pick = (event: ChangeEvent<HTMLInputElement>): void => {
    add([...(event.target.files ?? [])]);
    event.target.value = '';
  };
  const failure = refusal || problem;
  return (
    <Box sx={{ pl: 3, minWidth: 0 }}>
      <AttachedFiles files={task.attachments} />
      {editable ? (
        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5, alignItems: 'center' }}>
          {task.attachments.map((file) => (
            <Button
              key={file.id}
              size="small"
              disabled={saving}
              onClick={() => void save(kept.filter((id) => id !== file.id))}
            >
              {`Remove ${file.name}`}
            </Button>
          ))}
          <Button size="small" component="label" disabled={saving || busy}>
            Add files
            <input hidden multiple type="file" onChange={pick} />
          </Button>
        </Box>
      ) : null}
      {failure ? (
        <Typography role="alert" variant="caption" color="error" sx={{ display: 'block' }}>
          {failure}
        </Typography>
      ) : null}
    </Box>
  );
}
