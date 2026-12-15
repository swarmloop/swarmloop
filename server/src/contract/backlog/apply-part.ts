import { applyListPart } from '../views/live-parts';
import { BACKLOG_EVENTS_SHOWN, type BacklogSummary, type BacklogView } from './backlog';
import type { BacklogChatView, BacklogItemsPart, LiveBacklog } from './chat';

/** The view after the items a write or a batch of run changes touched, as a read of the page would show it. */
export function applyItems(view: BacklogView, items: BacklogItemsPart): BacklogView {
  const held = new Set(view.events.map((event) => JSON.stringify(event)));
  const added = items.events.filter((event) => !held.has(JSON.stringify(event)));
  return {
    ...view,
    ...items.own,
    tasks: applyListPart(view.tasks, items.tasks, (task) => task.slug) ?? view.tasks,
    milestones: applyListPart(view.milestones, items.milestones, (item) => String(item.number)) ?? view.milestones,
    requirements: items.requirements ?? view.requirements,
    decisionCount: items.decisionCount,
    events: [...added, ...view.events].slice(0, BACKLOG_EVENTS_SHOWN),
  };
}

/** The chat after a message or a turn: a message is kept once by its id, and a turn is the last turn. */
export function applyChat(chat: BacklogChatView, entry: Pick<LiveBacklog, 'message' | 'turn'>): BacklogChatView {
  const { message, turn } = entry;
  const messages = message
    ? chat.messages.some((held) => held.id === message.id)
      ? chat.messages.map((held) => (held.id === message.id ? message : held))
      : [...chat.messages, message]
    : chat.messages;
  return { ...chat, messages, lastTurn: turn ?? chat.lastTurn };
}

/** The later of two times, as ISO text; null when both are none. */
function later(first: string | null, second: string | null): string | null {
  if (first === null || second === null) return first ?? second;
  return Date.parse(second) > Date.parse(first) ? second : first;
}

/** The list after an event: the summaries it carries are applied by the list rule, and a message moves its backlog's time. */
export function applySummaries(list: BacklogSummary[], entry: LiveBacklog): BacklogSummary[] {
  const applied = entry.summaries ? (applyListPart(list, entry.summaries, nameOf) ?? list) : list;
  const held = list.find((summary) => summary.name === entry.backlog);
  const own = applied.find((summary) => summary.name === entry.backlog);
  if (own === undefined) return applied;
  const lastMessageAt = later(later(held?.lastMessageAt ?? null, own.lastMessageAt), entry.message?.createdAt ?? null);
  return lastMessageAt === own.lastMessageAt
    ? applied
    : applied.map((summary) => (summary === own ? { ...summary, lastMessageAt } : summary));
}

function nameOf(summary: BacklogSummary): string {
  return summary.name;
}
