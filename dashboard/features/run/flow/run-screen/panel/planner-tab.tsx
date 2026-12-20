import type { ReactElement } from 'react';
import Box from '@mui/material/Box';
import Skeleton from '@mui/material/Skeleton';
import type { FlowView } from '@contract/api';
import { feedEntries } from '../../../conversation/entries/talk-entries';
import { ConversationFeed } from '../../../conversation/feed';
import { MessageBox } from '../../../conversation/message-box';
import { useConversation } from '../../../conversation/use-conversation';
import { TabBody } from './tab-body';

/** The shape of the conversation while it is read: a few messages of the feed and the message box under them. */
function PlannerSkeleton(): ReactElement {
  return (
    <Box aria-label="Loading the planner" sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, mt: 2 }}>
      <Skeleton variant="rounded" height={72} sx={{ width: '70%' }} />
      <Skeleton variant="rounded" height={96} sx={{ width: '85%', alignSelf: 'flex-end' }} />
      <Skeleton variant="rounded" height={72} sx={{ width: '70%' }} />
      <Skeleton variant="rounded" height={96} />
    </Box>
  );
}

/** The run's conversation: its questions with their answers, the planner's replies, the returns, and the message box at the bottom. */
export function PlannerTab({
  flow,
  onResume,
  onChange,
}: {
  flow: FlowView;
  onResume: () => void;
  onChange: (flow: FlowView) => void;
}): ReactElement {
  const { view, error, loading, retry } = useConversation(flow.key);
  return (
    <TabBody loading={loading} error={error} retry={retry} skeleton={<PlannerSkeleton />}>
      {view ? (
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, minWidth: 0, mt: 2 }}>
          <ConversationFeed
            flow={flow}
            view={view}
            entries={feedEntries(view.entries, view.parentKey)}
            onResume={onResume}
          />
          <MessageBox flow={flow} mode={view.composer} onChange={onChange} />
        </Box>
      ) : null}
    </TabBody>
  );
}
