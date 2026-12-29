'use client';

import { type ReactElement, useState } from 'react';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import type { BacklogDecisionView, BacklogView } from '@contract/backlog/backlog';
import type { BacklogChatView, BacklogItemsPart } from '@contract/backlog/chat';
import { AttachedFiles } from '../../../components/images/attached-files';
import { resumeBacklogTurn } from '../../../lib/endpoints/backlog-endpoints';
import { FeedLog, InfoLine, MessageBubble, ProblemCard } from '../../run';
import { BacklogMessageBox } from './backlog-message-box';
import { type ChatRow, chatRows } from './rows';
import { stateWord, toEntry } from './message-entry';
import { ProposalEntry } from './proposal-entry';
import { StartButtons } from './start-buttons';
import { ThinkingRow } from './thinking-row';

interface BacklogChatProps {
  view: BacklogView;
  chat: BacklogChatView;
  /** What the planner decided, shown among the messages by time. */
  decisions?: readonly BacklogDecisionView[];
  login: string | null;
  /** The slug of the task the page is about; the message box carries it as a chip. */
  about?: string | null;
  /** The unsent text of each backlog, by name; the message box keeps its draft there. */
  drafts?: Map<string, string>;
  onItems: (items: BacklogItemsPart) => void;
  onChat: (chat: BacklogChatView) => void;
}

/** The chat with a backlog's planner: the conversation of the run, its message box at the bottom. */
export function BacklogChat({
  view,
  chat,
  decisions = [],
  login,
  about = null,
  drafts,
  onItems,
  onChat,
}: BacklogChatProps): ReactElement {
  const [error, setError] = useState<string | null>(null);
  const owner = login !== null && login === view.owner;
  const rows = chatRows(chat, view, login, decisions);
  const resume = (): void => {
    setError(null);
    resumeBacklogTurn(view.name)
      .then(onChat)
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'The turn was not resumed'));
  };
  const draw = (row: ChatRow): ReactElement | null => {
    switch (row.type) {
      case 'older':
        return <InfoLine key={row.key} sentence={row.sentence} />;
      case 'decision':
        return <InfoLine key={row.key} sentence={row.sentence} />;
      case 'info':
        return (
          <Box key={row.key}>
            <InfoLine sentence={row.sentence} />
            {row.attachments ? (
              <Box sx={{ px: 1 }}>
                <AttachedFiles files={row.attachments} />
              </Box>
            ) : null}
          </Box>
        );
      case 'message':
        return (
          <MessageBubble key={row.key} entry={toEntry(row.message)} meta={stateWord(row.message)}>
            {owner && row.offers.length > 0 ? <StartButtons view={view} offers={row.offers} onItems={onItems} /> : null}
          </MessageBubble>
        );
      case 'proposal':
        return (
          <ProposalEntry
            key={row.key}
            view={view}
            tasks={chat.tasks}
            message={row.message}
            number={row.milestone.number}
            offers={row.offers}
            owner={owner}
            onItems={onItems}
          />
        );
      case 'problem':
        return (
          <ProblemCard
            key={row.key}
            sentence={row.sentence}
            reason={row.reason}
            resume={row.resume ? { label: 'Resume', disabled: false, onClick: resume } : undefined}
          />
        );
      case 'working':
        return <ThinkingRow key={row.key} startedAt={row.startedAt} />;
    }
  };
  return (
    <Box
      component="section"
      aria-label="Chat"
      sx={{ height: '100%', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}
    >
      <FeedLog count={rows.length}>{rows.map(draw)}</FeedLog>
      {error ? (
        <Typography color="error" variant="body2" role="alert">
          {error}
        </Typography>
      ) : null}
      <BacklogMessageBox
        key={`${view.name}:${about ?? ''}`}
        name={view.name}
        owner={view.owner}
        isOwner={owner}
        about={about}
        drafts={drafts}
        onChat={onChat}
      />
    </Box>
  );
}
