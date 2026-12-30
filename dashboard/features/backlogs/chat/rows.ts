import type { BacklogDecisionView, BacklogTaskName, BacklogView } from '@contract/backlog/backlog';
import type { BacklogChatView, BacklogMessageView } from '@contract/backlog/chat';
import type { AttachmentRef } from '@contract/documents/attachments';
import { settled } from '@contract/steps/subtask';
import { localTime } from '../../../lib/format/format';
import { actionSentence } from './action-words';

type Milestone = BacklogView['milestones'][number];

/** A start the planner offered on a message that the owner can still take: a milestone (the first proposed one also starts the backlog), or a task. */
export type LiveOffer =
  { kind: 'milestone'; number: number; first: boolean } | { kind: 'task'; slug: string; title: string };

export type ChatRow =
  | { type: 'older'; key: string; sentence: string }
  | { type: 'message'; key: string; message: BacklogMessageView; offers: LiveOffer[] }
  | { type: 'proposal'; key: string; message: BacklogMessageView; milestone: Milestone; offers: LiveOffer[] }
  | { type: 'info'; key: string; sentence: string; attachments?: AttachmentRef[] }
  | { type: 'decision'; key: string; sentence: string }
  | { type: 'problem'; key: string; sentence: string; reason: string; resume: boolean }
  | { type: 'working'; key: string; startedAt: string | null };

interface Dated {
  at: string;
  row: ChatRow;
}

/**
 * The starts of a message the owner can still take: the milestone it proposes and the starts it offers, each only
 * while the milestone is still proposed, or the task has not started and is not settled.
 */
export function liveOffers(
  message: BacklogMessageView,
  view: BacklogView,
  first: number | undefined,
  tasks: readonly BacklogTaskName[],
): LiveOffer[] {
  const offered = message.offers.map((offer) => ('milestone' in offer ? offer.milestone : offer.task));
  const asked = [...(message.proposes === null ? [] : [message.proposes]), ...offered];
  const live: LiveOffer[] = [];
  for (const name of new Set(asked)) {
    if (typeof name === 'number') {
      const milestone = view.milestones.find((item) => item.number === name);
      if (milestone?.status === 'proposed') live.push({ kind: 'milestone', number: name, first: name === first });
      continue;
    }
    const task = tasks.find((item) => item.slug === name);
    if (task && !task.runKey && !settled(task)) {
      live.push({ kind: 'task', slug: name, title: task.title });
    }
  }
  return live;
}

function messageRow(
  message: BacklogMessageView,
  view: BacklogView,
  first: number | undefined,
  tasks: readonly BacklogTaskName[],
): ChatRow {
  const key = `message-${message.id}`;
  if (message.kind === 'info' || message.kind === 'refused' || message.kind === 'failed') {
    // A line that passes a question on carries the question's images, so the person sees what they are asked about.
    const files = message.attachments ?? [];
    return { type: 'info', key, sentence: message.text, ...(files.length > 0 ? { attachments: files } : {}) };
  }
  const milestone = view.milestones.find((item) => item.number === message.proposes);
  const offers = message.author === 'planner' ? liveOffers(message, view, first, tasks) : [];
  if (milestone?.status === 'proposed' && message.author === 'planner') {
    return { type: 'proposal', key, message, milestone, offers };
  }
  return { type: 'message', key, message, offers };
}

/** A decision's line: the planner's own, or the person's, by who said it. */
function decisionSentence(decision: BacklogDecisionView): string {
  const speaker = decision.saidBy === 'planner' ? 'planner' : decision.who;
  return `${speaker} decided: ${decision.text}`;
}

function olderSentence(older: number): string {
  return `${older} older ${older === 1 ? 'message is' : 'messages are'} left out.`;
}

type Turn = NonNullable<BacklogChatView['lastTurn']>;

/** What a turn that waits says: why, and when the planner tries again. */
function waitingSentence(turn: Turn): string {
  return turn.nextTryAt ? `${turn.reason} The planner tries again at ${localTime(turn.nextTryAt)}.` : turn.reason;
}

function workingRow(turn: Turn): ChatRow {
  return { type: 'working', key: 'turn', startedAt: turn.startedAt ?? null };
}

function turnRow(chat: BacklogChatView, owner: boolean): ChatRow | null {
  const turn = chat.lastTurn ?? undefined;
  if (turn?.status === 'applied' && turn.nextTryAt)
    return { type: 'info', key: 'turn', sentence: waitingSentence(turn) };
  switch (turn?.status) {
    case 'failed':
      return {
        type: 'problem',
        key: 'turn',
        sentence: 'The planner could not finish its turn.',
        reason: turn.reason,
        resume: owner,
      };
    case 'waiting':
      return { type: 'info', key: 'turn', sentence: waitingSentence(turn) };
    case 'running':
      return turn.reason ? { type: 'info', key: 'turn', sentence: turn.reason } : workingRow(turn);
    case 'applied':
      return workingRow(turn);
    case 'done':
    case undefined:
      return null;
  }
}

/**
 * The rows of the backlog chat, oldest first and newest last: the messages, the person's own actions by hand, and
 * at the end the state of the last turn. A line at the top says how many older messages are left out.
 */
export function chatRows(
  chat: BacklogChatView,
  view: BacklogView,
  login: string | null,
  decisions: readonly BacklogDecisionView[] = [],
): ChatRow[] {
  const first = view.milestones
    .filter((milestone) => milestone.status === 'proposed')
    .map((milestone) => milestone.number)
    .sort((a, b) => a - b)[0];
  const dated: Dated[] = [
    ...chat.messages.map((message) => ({ at: message.createdAt, row: messageRow(message, view, first, chat.tasks) })),
    ...chat.events
      .filter((event) => event.kind === 'action' && event.facts.via === undefined)
      .map((event, index) => ({
        at: event.at,
        row: { type: 'info' as const, key: `action-${index}`, sentence: actionSentence(chat.tasks, event.facts) },
      })),
    ...decisions.map((decision) => ({
      at: decision.at,
      row: { type: 'decision' as const, key: `decision-${decision.id}`, sentence: decisionSentence(decision) },
    })),
  ];
  const rows = dated.sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).map((item) => item.row);
  const turn = turnRow(chat, login !== null && login === view.owner);
  return [
    ...(chat.older > 0 ? [{ type: 'older' as const, key: 'older', sentence: olderSentence(chat.older) }] : []),
    ...rows,
    ...(turn ? [turn] : []),
  ];
}
