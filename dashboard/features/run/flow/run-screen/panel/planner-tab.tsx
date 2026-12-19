import type { ReactElement } from 'react';
import Box from '@mui/material/Box';
import type { FlowView } from '@contract/api';
import { feedEntries } from '../../../conversation/entries/talk-entries';
import { ConversationFeed } from '../../../conversation/feed';
import { MessageBox } from '../../../conversation/message-box';
import { noRetry, TabBody, TabSkeleton } from './tab-body';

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
  const entries = feedEntries(flow.conversation?.entries ?? [], flow.conversation?.parentKey);
  const mode = flow.conversation?.composer;
  return (
    <TabBody loading={false} error={null} retry={noRetry} skeleton={<TabSkeleton label="Loading the planner" />}>
      <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, minWidth: 0, mt: 2 }}>
        <ConversationFeed flow={flow} entries={entries} onResume={onResume} />
        {mode ? <MessageBox flow={flow} mode={mode} onChange={onChange} /> : null}
      </Box>
    </TabBody>
  );
}
