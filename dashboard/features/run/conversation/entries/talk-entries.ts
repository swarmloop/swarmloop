import type { PlanChatEntry } from '@contract/backlog/plan-chat';
import type { AgentTalk, FeedEntry } from '../words';

/** A step as it is named in a sentence: `Implement`, `Implement improve`, `The quality reviewer`, `The subtask`. */
export function askerName(from: string | undefined): string {
  if (!from) return 'A step';
  if (from.startsWith('subtask:')) return 'The subtask';
  if (from.startsWith('code-review-')) return `The ${from.slice('code-review-'.length)} reviewer`;
  const words = from.replace(/-/g, ' ');
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
}

const ESCALATE = /^escalate-/;

/** True for the planner's words to a step: its `from` names the asker, so it is never a reply to the person. */
const toStep = (entry: PlanChatEntry | undefined): entry is PlanChatEntry =>
  entry?.kind === 'answer' && entry.role === 'planner' && entry.from !== undefined;

/** The entries one line of talk is drawn from: its question or lone escalation, the answer and the escalation. */
interface Line {
  answer?: PlanChatEntry;
  escalation?: PlanChatEntry;
}

/** One line of talk from its question or lone escalation, the answer to it and the escalation of it. */
function lineTalk(entry: PlanChatEntry, { answer, escalation }: Line, to: string): AgentTalk {
  const files = entry.attachments ?? escalation?.attachments;
  const asked = entry.kind === 'question';
  return {
    key: entry.key,
    role: 'talk',
    at: entry.at,
    who: asked ? askerName(entry.from) : answer ? askerName(answer.from) : 'The planner',
    to: asked || answer ? to : 'you',
    asked: entry.text,
    ...(answer ? { answered: answer.text } : {}),
    ...(escalation && (asked || answer) ? { escalated: true } : {}),
    ...(escalation ? { escalation: escalation.key } : {}),
    ...(files?.length ? { attachments: files } : {}),
  };
}

/**
 * What the feed shows of the stored plan chat: a step's question, the planner's answer to it and an escalation of it
 * become one line of talk between agents; the person's messages and the planner's plain replies stay as they are.
 * An answer is named by the question it belongs to (`answer-<question key>`), as an escalation is (`escalate-<question key>`),
 * and the answer to an escalation by its own key. An answer with an asker that no line took is a line of its own.
 */
export function feedEntries(entries: readonly PlanChatEntry[], parentKey?: string): FeedEntry[] {
  const byKey = new Map(entries.map((entry) => [entry.key, entry]));
  const to = parentKey ? "the parent's planner" : 'the planner';
  const questionOf = (escalation: PlanChatEntry): PlanChatEntry | undefined => {
    const asked = byKey.get(escalation.key.replace(ESCALATE, ''));
    return asked?.kind === 'question' ? asked : undefined;
  };
  const lineOf = (entry: PlanChatEntry): Line => {
    if (entry.kind === 'question') {
      const own = byKey.get(`answer-${entry.key}`);
      const passed = byKey.get(`answer-escalate-${entry.key}`);
      return { answer: own ?? (toStep(passed) ? passed : undefined), escalation: byKey.get(`escalate-${entry.key}`) };
    }
    const base = entry.key.replace(ESCALATE, '');
    const passed = [byKey.get(`answer-${entry.key}`), byKey.get(`answer-${base}`)].find(toStep);
    return { answer: passed, escalation: entry };
  };
  const lines = new Map<string, Line>();
  const taken = new Set<string>();
  for (const entry of entries) {
    const lone = entry.kind === 'escalation' && !questionOf(entry);
    if (entry.kind !== 'question' && !lone) continue;
    const line = lineOf(entry);
    lines.set(entry.key, line);
    for (const part of [line.answer, line.escalation]) {
      if (part && part !== entry) taken.add(part.key);
    }
  }
  const feed: FeedEntry[] = [];
  for (const entry of entries) {
    const line = lines.get(entry.key);
    if (taken.has(entry.key)) continue;
    if (line) {
      feed.push(lineTalk(entry, line, to));
    } else if (toStep(entry)) {
      feed.push({ key: entry.key, role: 'talk', at: entry.at, who: askerName(entry.from), to, answered: entry.text });
    } else {
      feed.push(entry);
    }
  }
  return feed;
}
