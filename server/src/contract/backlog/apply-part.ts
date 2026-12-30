import { chatNamed, isNamed, type ChatNamed } from './chat-names';
import { applyListPart } from '../views/live-parts';
import {
  BACKLOG_EVENTS_SHOWN,
  type BacklogDecisionView,
  type BacklogEventView,
  type BacklogShown,
  type BacklogSummary,
  type BacklogTaskName,
  type BacklogTaskView,
  type BacklogView,
} from './backlog';
import type { BacklogChatView, BacklogItemsPart, LiveBacklog } from './chat';

/**
 * The decisions after a part: the held ones without those it ends, then its decisions newer than the newest one left.
 * Applying a part twice adds nothing, and a part that ends and adds nothing gives the held list itself.
 */
export function applyDecisions(held: BacklogDecisionView[], items: BacklogItemsPart): BacklogDecisionView[] {
  const ended = new Set(items.endedDecisions);
  const kept = held.filter((decision) => !ended.has(decision.id));
  const last = kept.at(-1)?.id ?? 0;
  const added =
    items.lastDecisionId === null || items.lastDecisionId <= last
      ? []
      : items.decisions.filter((decision) => decision.id > last);
  return kept.length === held.length && added.length === 0 ? held : [...kept, ...added];
}

/** True for a task of the milestone word a view was read with. */
function isShown(task: BacklogTaskView, shown: BacklogShown | null): boolean {
  if (shown === null) return false;
  if (shown === 'all') return true;
  return shown === 'items' ? task.milestone === null : task.milestone === shown;
}

/** The view after the items a write or a batch of run changes touched, as a read of the page would show it. */
export function applyItems(view: BacklogView, items: BacklogItemsPart): BacklogView {
  const tasks = applyListPart(view.tasks, items.tasks, (task) => task.slug) ?? view.tasks;
  return {
    ...view,
    ...items.own,
    tasks: tasks.filter((task) => isShown(task, view.shown)),
    taskCount: items.tasks.order.length,
    milestones: applyListPart(view.milestones, items.milestones, (item) => String(item.number)) ?? view.milestones,
    requirements: items.requirements ?? view.requirements,
    lastDecisionId: items.lastDecisionId ?? view.lastDecisionId,
  };
}

/** A task row as the chat names it. */
function nameOf(task: BacklogTaskView): BacklogTaskName {
  const { slug, title, milestone, status, runKey } = task;
  return { slug, title, milestone, status, runKey };
}

/** The events a part adds to the held ones: newest first, each once, the newest few kept. */
function withEvents(held: BacklogEventView[], added: BacklogEventView[]): BacklogEventView[] {
  const known = new Set(held.map((event) => JSON.stringify(event)));
  return [...added.filter((event) => !known.has(JSON.stringify(event))), ...held].slice(0, BACKLOG_EVENTS_SHOWN);
}

/** The names of the tasks a chat names, from the names it holds and the rows a part changed, in the part's task order. */
function withNames(held: BacklogTaskName[], tasks: BacklogItemsPart['tasks'], named: ChatNamed): BacklogTaskName[] {
  const changed = new Map(tasks.changed.map((task) => [task.slug, nameOf(task)]));
  const removed = new Set(tasks.removed);
  const known = new Map(held.filter((name) => !removed.has(name.slug)).map((name) => [name.slug, name]));
  for (const [slug, name] of changed) known.set(slug, name);
  const wanted = [...known.values()].filter((name) => isNamed(name, named));
  const place = new Map(tasks.order.map((slug, index) => [slug, index]));
  return wanted.sort((first, second) => (place.get(first.slug) ?? 0) - (place.get(second.slug) ?? 0));
}

/** The names a chat holds with the given ones laid over them by slug, new ones last. */
function withMessageNames(held: BacklogTaskName[], names: BacklogTaskName[]): BacklogTaskName[] {
  const given = new Map(names.map((name) => [name.slug, name]));
  const kept = held.map((name) => given.get(name.slug) ?? name);
  return [...kept, ...names.filter((name) => !held.some((other) => other.slug === name.slug))];
}

/** The chat after a message, a turn or the items of a write: a message is kept once by its id, and a turn is the last turn. */
export function applyChat(
  chat: BacklogChatView,
  entry: Pick<LiveBacklog, 'message' | 'turn' | 'items' | 'names'>,
): BacklogChatView {
  const { message, turn, items, names } = entry;
  const messages = message
    ? chat.messages.some((held) => held.id === message.id)
      ? chat.messages.map((held) => (held.id === message.id ? message : held))
      : [...chat.messages, message]
    : chat.messages;
  const events = items ? withEvents(chat.events, items.events) : chat.events;
  const named = chatNamed(events, messages);
  const held = names ? withMessageNames(chat.tasks, names) : chat.tasks;
  return {
    ...chat,
    messages,
    lastTurn: turn ?? chat.lastTurn,
    events,
    tasks: items ? withNames(held, items.tasks, named) : held.filter((name) => isNamed(name, named)),
  };
}

/** The later of two times, as ISO text; null when both are none. */
function later(first: string | null, second: string | null): string | null {
  if (first === null || second === null) return first ?? second;
  return Date.parse(second) > Date.parse(first) ? second : first;
}

/** The list after an event: the summaries it carries are applied by the list rule, and a message moves its backlog's time. */
export function applySummaries(list: BacklogSummary[], entry: LiveBacklog): BacklogSummary[] {
  const applied = entry.summaries ? (applyListPart(list, entry.summaries, summaryNameOf) ?? list) : list;
  const held = list.find((summary) => summary.name === entry.backlog);
  const own = applied.find((summary) => summary.name === entry.backlog);
  if (own === undefined) return applied;
  const lastMessageAt = later(later(held?.lastMessageAt ?? null, own.lastMessageAt), entry.message?.createdAt ?? null);
  return lastMessageAt === own.lastMessageAt
    ? applied
    : applied.map((summary) => (summary === own ? { ...summary, lastMessageAt } : summary));
}

function summaryNameOf(summary: BacklogSummary): string {
  return summary.name;
}
