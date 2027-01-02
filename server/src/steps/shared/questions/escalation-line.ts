import type { PlanChatEntry } from '../../../contract/backlog/plan-chat';
import { answered } from './answers';

/** The question for the person that a planner's escalation makes: one line, built the same way to write and to match. */
export function escalationLine(escalation: PlanChatEntry): string {
  const step = (escalation.from ?? 'a step').replace(/-/g, ' ');
  const text = escalation.text.trim().replace(/\s*\n\s*/g, ' ');
  const images = escalation.attachments?.length ? ` with ${escalation.attachments.length} image(s)` : '';
  return `${step} asks${images}: ${text} (asked ${escalation.at})`;
}

/** The ones of the waiting escalations `pending` whose question the answers document `answersBody` gives an answer to. */
export function answeredAmong(pending: PlanChatEntry[], answersBody: string): PlanChatEntry[] {
  const given = answered(answersBody);
  return pending.filter((entry) => (given.get(escalationLine(entry)) ?? '').trim() !== '');
}
