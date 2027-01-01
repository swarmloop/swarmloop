import type { FlowView } from '@contract/api';
import { ERROR_CODES } from '@contract/reasons/error-codes';
import { blockedOnPerson, heldByPlanner } from '@contract/states/waits';
import type { PlanChatEntry } from '@contract/backlog/plan-chat';
import type { AttachmentRef } from '@contract/documents/attachments';
import { localTime } from '../../../lib/format/format';

/** Talk between agents, as one sentence for a person: who asked whom what, and what came back. */
export interface AgentTalk {
  key: string;
  role: 'talk';
  /** ISO time, UTC. */
  at: string;
  /** Plain words, for example `Implement` or `The subtask`. */
  who: string;
  /** Plain words, for example `the planner` or `the parent's planner`. */
  to: string;
  /** What was asked; none for an answer that no question of the chat came before. */
  asked?: string;
  answered?: string;
  /** True when the planner could not settle it and passed it on to the person. */
  escalated?: boolean;
  /** The key of the plan chat entry that passed the question on to the person; the card of that question stores it. */
  escalation?: string;
  /** The files the question came with, of its entry or of its escalation. */
  attachments?: AttachmentRef[];
}

/** What the feed shows in order: the person's messages, the planner's replies and talk between agents. */
export type FeedEntry = PlanChatEntry | AgentTalk;

export const isTalk = (entry: FeedEntry): entry is AgentTalk => entry.role === 'talk';

/** A text longer than this many lines is folded under a line that says what it is. */
const FOLD_LINES = 12;

export const isLong = (text: string): boolean => text.split('\n').length > FOLD_LINES;

const ISO_TIME = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?Z?/g;
const ERROR_CODE = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+: /;
const JSON_BLOCK = /```json[\s\S]*?(?:```|$)/g;

/** A line the dashboard did not build, in plain words: no error code in front of it, no ISO time in it. */
export function plainText(text: string): string {
  return text
    .split('\n')
    .map((line) => line.replace(ERROR_CODE, '').replace(ISO_TIME, (iso) => localTime(iso)))
    .join('\n');
}

/** What the planner says of itself while it replies: the text without its result block. */
export const spokenText = (text: string): string => text.replace(JSON_BLOCK, '').trim();

const oneLine = (text: string): string =>
  text
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.!?]+$/, '');

/** `Implement asked the planner which pagination to keep; the planner answered: cursor, as in the brief.` */
export function talkSentence(talk: AgentTalk): string {
  if (talk.asked === undefined) {
    return `${talk.who} got an answer from ${talk.to}: ${oneLine(talk.answered ?? '')}.`;
  }
  const asked = `${talk.who} asked ${talk.to}: ${oneLine(talk.asked)}`;
  const passed = talk.escalated ? '; the planner passed it on to you' : '';
  const answer = talk.answered ? `; the answer was: ${oneLine(talk.answered)}` : '';
  return `${asked}${passed}${answer}.`;
}

/** The line of a run that waits for a usage limit, with the local time it goes on. Null for any other run. */
export function limitWaitSentence(flow: FlowView): string | null {
  const reason = flow.stateReason;
  if (reason?.code !== ERROR_CODES.RUNTIME_LIMIT || !reason.limit) {
    return null;
  }
  return `Waiting for the ${reason.limit.runtime} usage limit. The run goes on at ${localTime(reason.limit.resumesAt)}.`;
}

/**
 * True when a person or the planner has to act before the run goes on: a failed or stopped run, a run its planner holds or
 * passed on to a person, a blocked part, or a waiting run held on git access or a usage limit with no time it ends. A run
 * that waits on its own work, an answer or a return is not one. The words of a held run come from the server's sentence.
 */
export function waitsForPerson(flow: FlowView): boolean {
  if (
    flow.state === 'stopped' ||
    heldByPlanner(flow.state, flow.stateReason) ||
    blockedOnPerson(flow.state, flow.stateReason)
  ) {
    return true;
  }
  const reason = flow.stateReason;
  if (flow.state !== 'waiting' || !reason) {
    return false;
  }
  return reason.code === ERROR_CODES.GIT_AUTH || (reason.code === ERROR_CODES.RUNTIME_LIMIT && !reason.limit);
}
