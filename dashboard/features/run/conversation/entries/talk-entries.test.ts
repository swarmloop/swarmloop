import { describe, expect, it } from 'vitest';
import type { PlanChatEntry } from '@contract/backlog/plan-chat';
import { talkSentence, type AgentTalk } from '../words';
import { feedEntries } from './talk-entries';

const at = '2026-11-15T07:11:43.444Z';
const planner = (key: string, text: string, extra: Partial<PlanChatEntry> = {}): PlanChatEntry => ({
  key,
  role: 'planner',
  text,
  at,
  state: 'taken',
  ...extra,
});

describe('feedEntries', () => {
  it('turns a step question and the planner answer to it into one line of talk', () => {
    const entries = [
      planner('ask-implement-a1', 'Which pagination to keep?', { kind: 'question', from: 'implement' }),
      planner('answer-ask-implement-a1', 'Cursor, as in the brief.', { kind: 'answer', from: 'implement' }),
    ];

    const feed = feedEntries(entries);

    expect(feed).toHaveLength(1);
    expect(talkSentence(feed[0] as AgentTalk)).toBe(
      'Implement asked the planner: Which pagination to keep; the answer was: Cursor, as in the brief.',
    );
  });

  it('names a reviewer and an improve step in words', () => {
    const feed = feedEntries([
      planner('ask-code-review-quality-a1', 'Is the helper public?', { kind: 'question', from: 'code-review-quality' }),
      planner('ask-implement-improve-a2', 'Keep the flag?', { kind: 'question', from: 'implement-improve' }),
    ]) as AgentTalk[];

    expect(feed.map((talk) => talk.who)).toEqual(['The quality reviewer', 'Implement improve']);
  });

  it('shows an escalation with its question as one line that says the planner passed it on', () => {
    const feed = feedEntries([
      planner('ask-implement-a1', 'Which store?', { kind: 'question', from: 'implement' }),
      planner('escalate-ask-implement-a1', 'Pick the store for the logs.', { kind: 'escalation', from: 'implement' }),
    ]);

    expect(feed).toHaveLength(1);
    expect(talkSentence(feed[0] as AgentTalk)).toBe(
      'Implement asked the planner: Which store; the planner passed it on to you.',
    );
  });

  it('carries the key of the escalation on a joined line and on a lone escalation, and none without one', () => {
    const feed = feedEntries([
      planner('ask-implement-a1', 'Which store?', { kind: 'question', from: 'implement' }),
      planner('escalate-ask-implement-a1', 'Pick the store.', { kind: 'escalation', from: 'implement' }),
      planner('escalate-lone', 'Pick the format.', { kind: 'escalation', from: 'implement' }),
      planner('ask-implement-a2', 'Which name?', { kind: 'question', from: 'implement' }),
    ]) as AgentTalk[];

    expect(feed.map((talk) => talk.escalation)).toEqual(['escalate-ask-implement-a1', 'escalate-lone', undefined]);
  });

  it('never shows the planner words to a step as a reply, with or without a question entry', () => {
    const feed = feedEntries([
      planner('escalate-ask-a1', 'Pick the store.', { kind: 'escalation', from: 'implement' }),
      planner('answer-escalate-ask-a1', 'Use the cache.', { kind: 'answer', from: 'implement' }),
      planner('ask-b1', 'Which name?', { kind: 'question', from: 'implement' }),
      planner('escalate-ask-b1', 'Name it.', { kind: 'escalation', from: 'implement' }),
      planner('answer-escalate-ask-b1', 'Call it store.', { kind: 'answer', from: 'implement' }),
      planner('review-answer-7', 'Keep it.', { kind: 'answer', from: 'code-review-quality' }),
    ]) as AgentTalk[];

    expect(feed.every((entry) => entry.role === 'talk')).toBe(true);
    expect(feed.map(talkSentence)).toEqual([
      'Implement asked the planner: Pick the store; the planner passed it on to you; the answer was: Use the cache.',
      'Implement asked the planner: Which name; the planner passed it on to you; the answer was: Call it store.',
      'The quality reviewer got an answer from the planner: Keep it.',
    ]);
    expect(feed[0].escalation).toBe('escalate-ask-a1');
  });

  it('keeps a plain reply and an escalation with no answer as they are, and carries the files of the ask', () => {
    const picture = { id: 'p', name: 'home.png', size: 1, path: '/files/proj-1/images/plan/1/home.png' };
    const feed = feedEntries([
      planner('reply-1', 'Done.'),
      planner('escalate-lone', 'Pick.', { kind: 'escalation', from: 'implement', attachments: [picture] }),
      planner('ask-c1', 'Ok?', { kind: 'question', from: 'plan' }),
      planner('escalate-ask-c1', 'Ok?', { kind: 'escalation', from: 'plan', attachments: [picture] }),
    ]);

    expect(feed[0]).toMatchObject({ key: 'reply-1', role: 'planner' });
    expect(feed[1]).toMatchObject({ role: 'talk', to: 'you', attachments: [picture] });
    expect(feed[2]).toMatchObject({ role: 'talk', escalation: 'escalate-ask-c1', attachments: [picture] });
  });

  it('joins an escalation with the answer named by its question key when no question entry exists', () => {
    const feed = feedEntries([
      planner('escalate-ask-d1', 'Pick the store.', { kind: 'escalation', from: 'implement' }),
      planner('answer-ask-d1', 'Use the cache.', { kind: 'answer', from: 'implement' }),
    ]) as AgentTalk[];

    expect(feed).toHaveLength(1);
    expect(feed[0]).toMatchObject({ role: 'talk', asked: 'Pick the store.', escalation: 'escalate-ask-d1' });
    expect(talkSentence(feed[0])).toBe(
      'Implement asked the planner: Pick the store; the planner passed it on to you; the answer was: Use the cache.',
    );
  });

  it('keeps the second answer of one line as a line of its own', () => {
    const feed = feedEntries([
      planner('ask-e1', 'Which store?', { kind: 'question', from: 'implement' }),
      planner('answer-ask-e1', 'Use the cache.', { kind: 'answer', from: 'implement' }),
      planner('answer-escalate-ask-e1', 'Or the disk.', { kind: 'answer', from: 'implement' }),
    ]) as AgentTalk[];

    expect(feed.map(talkSentence)).toEqual([
      'Implement asked the planner: Which store; the answer was: Use the cache.',
      'Implement got an answer from the planner: Or the disk.',
    ]);
  });

  it('says the parent planner on a subtask page', () => {
    const [talk] = feedEntries(
      [planner('ask-implement-a1', 'Which store?', { kind: 'question', from: 'implement' })],
      'PROJ-1',
    );

    expect(talkSentence(talk as AgentTalk)).toBe("Implement asked the parent's planner: Which store.");
  });

  it('leaves the messages of a person and the replies of the planner as they are', () => {
    const entries: PlanChatEntry[] = [
      { key: 'message-1', role: 'person', author: 'ana', text: 'Add logging', at, state: 'taken' },
      planner('reply-1', 'Done.', { version: 2 }),
    ];

    expect(feedEntries(entries)).toEqual(entries);
  });
});
