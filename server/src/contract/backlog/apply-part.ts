import {
  BACKLOG_EVENTS_SHOWN,
  type BacklogMilestoneView,
  type BacklogSummary,
  type BacklogTaskView,
  type BacklogView,
} from './backlog';
import type { BacklogChatView, BacklogItemsPart, LiveBacklog } from './chat';

/** Rows by a key: the changed ones replace the held ones, a new one comes last, and `order` sorts the whole. */
function merged<T>(held: T[], changed: T[], keyOf: (row: T) => string | number, order: (row: T) => number): T[] {
  const next = new Map(held.map((row) => [keyOf(row), row]));
  for (const row of changed) next.set(keyOf(row), row);
  // A stable sort: rows of the same place keep the order they were held in.
  return [...next.values()].sort((first, second) => order(first) - order(second));
}

/** The view after the items a write or a batch of run changes touched, as a read of the page would show it. */
export function applyItems(view: BacklogView, items: BacklogItemsPart): BacklogView {
  const gone = new Set(items.removedTasks);
  const held = new Set(view.events.map((event) => JSON.stringify(event)));
  const added = items.events.filter((event) => !held.has(JSON.stringify(event)));
  return {
    ...view,
    ...items.own,
    tasks: merged<BacklogTaskView>(
      view.tasks.filter((task) => !gone.has(task.slug)),
      items.tasks,
      (task) => task.slug,
      (task) => task.position,
    ),
    milestones: merged<BacklogMilestoneView>(
      view.milestones,
      items.milestones,
      (milestone) => milestone.number,
      (milestone) => milestone.number,
    ),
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

/** The list after an event: the backlog's summary replaces its entry, a new backlog comes last, and a message moves its time. */
export function applySummaries(list: BacklogSummary[], entry: LiveBacklog): BacklogSummary[] {
  const sent = entry.summary;
  const held = list.find((summary) => summary.name === entry.backlog);
  const lastMessageAt = later(
    later(held?.lastMessageAt ?? null, sent?.lastMessageAt ?? null),
    entry.message?.createdAt ?? null,
  );
  const next = sent ?? held;
  if (next === undefined) return list;
  const summary = { ...next, lastMessageAt };
  return held ? list.map((one) => (one === held ? summary : one)) : [...list, summary];
}
