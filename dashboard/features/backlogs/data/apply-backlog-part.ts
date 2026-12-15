import { applyChat, applyItems, applySummaries } from '@contract/backlog/apply-part';
import type { BacklogSummary, BacklogView } from '@contract/backlog/backlog';
import type { BacklogChatView, LiveBacklog } from '@contract/backlog/chat';

/** What the backlog page holds: its view and its chat, loaded together. */
export interface BacklogPage {
  view: BacklogView;
  chat: BacklogChatView;
}

/** The page after an event of its backlog: the chat takes a message or a turn, the view takes the items. */
export function applyToPage(page: BacklogPage, entry: LiveBacklog): BacklogPage {
  return {
    view: entry.items ? applyItems(page.view, entry.items) : page.view,
    chat: applyChat(page.chat, entry),
  };
}

/** The backlogs list after an event: the backlog's summary and the time of its newest message. */
export function applyToList(list: BacklogSummary[], entry: LiveBacklog): BacklogSummary[] {
  return applySummaries(list, entry);
}
