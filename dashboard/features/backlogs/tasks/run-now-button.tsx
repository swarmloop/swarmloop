import { useState, type ReactElement } from 'react';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import type { BacklogView } from '@contract/backlog/backlog';
import type { BacklogItemsPart } from '@contract/backlog/chat';
import { runBacklogTaskNow } from '../../../lib/endpoints/backlog-endpoints';

/** Run now for the owner on a task that has not started; a refusal shows under it as one line. */
export function RunNowButton({
  view,
  slug,
  onItems,
}: {
  view: BacklogView;
  slug: string;
  onItems: (items: BacklogItemsPart) => void;
}): ReactElement {
  const [starting, setStarting] = useState(false);
  const [refusal, setRefusal] = useState('');
  const start = async (): Promise<void> => {
    setStarting(true);
    setRefusal('');
    try {
      onItems(await runBacklogTaskNow(view.name, slug));
    } catch (error) {
      setRefusal(error instanceof Error ? error.message : 'The run was refused.');
    } finally {
      setStarting(false);
    }
  };
  return (
    <>
      <Button size="small" variant="outlined" disabled={starting} onClick={() => void start()}>
        Run now
      </Button>
      {refusal !== '' ? (
        <Typography role="alert" variant="caption" color="error" sx={{ flexBasis: '100%' }}>
          {refusal}
        </Typography>
      ) : null}
    </>
  );
}
