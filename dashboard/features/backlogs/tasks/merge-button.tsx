import { useState, type ReactElement } from 'react';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import type { BacklogView } from '@contract/backlog/backlog';
import type { BacklogItemsPart } from '@contract/backlog/chat';
import { mergeBacklogTask } from '../../../lib/endpoints/backlog-endpoints';
import type { Task } from '../drag/milestone-groups';

/** Merge for the owner while the task is green and waits for the OK; a refusal shows under it as one line. */
export function MergeCell({
  view,
  task,
  onItems,
}: {
  view: BacklogView;
  task: Task;
  onItems: (items: BacklogItemsPart) => void;
}): ReactElement | null {
  const [merging, setMerging] = useState(false);
  const [refusal, setRefusal] = useState('');
  const merge = async (): Promise<void> => {
    setMerging(true);
    setRefusal('');
    try {
      onItems(await mergeBacklogTask(view.name, task.slug));
    } catch (error) {
      setRefusal(error instanceof Error ? error.message : 'The merge was refused.');
    } finally {
      setMerging(false);
    }
  };
  return (
    <>
      <Button size="small" variant="contained" disabled={merging} onClick={() => void merge()}>
        Merge
      </Button>
      {refusal !== '' ? (
        <Typography role="alert" variant="caption" color="error" sx={{ flexBasis: '100%' }}>
          {refusal}
        </Typography>
      ) : null}
    </>
  );
}
