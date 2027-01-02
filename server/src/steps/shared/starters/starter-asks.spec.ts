import type { PlanChatEntry } from '../../../contract/backlog/plan-chat';
import { asksForStarter } from './starter-asks';

function entry(key: string, at: string, extra: Partial<PlanChatEntry>): PlanChatEntry {
  return { key, role: 'planner', text: key, at, state: 'pending', ...extra };
}

describe('asksForStarter', () => {
  it('gives the pending escalations of implement and implement-improve, oldest first', () => {
    const entries = [
      entry('b', '2026-11-19T10:02:00Z', { kind: 'escalation', from: 'implement-improve' }),
      entry('a', '2026-11-19T10:01:00Z', { kind: 'escalation', from: 'implement' }),
    ];
    expect(asksForStarter({ entries }).map((item) => item.key)).toEqual(['a', 'b']);
  });

  it('leaves out an escalation an answer of the asking step already closed', () => {
    const entries = [
      entry('ask', '2026-11-19T10:01:00Z', { kind: 'escalation', from: 'implement' }),
      entry('reply', '2026-11-19T10:02:00Z', { kind: 'answer', from: 'implement', state: 'taken' }),
      entry('other', '2026-11-19T10:03:00Z', { kind: 'escalation', from: 'implement-improve' }),
    ];
    expect(asksForStarter({ entries }).map((item) => item.key)).toEqual(['other']);
  });

  it('leaves out entries that are not a pending escalation of an implement step', () => {
    const entries = [
      entry('research', '2026-11-19T10:01:00Z', { kind: 'escalation', from: 'research' }),
      entry('question', '2026-11-19T10:02:00Z', { kind: 'question', from: 'implement' }),
      entry('taken', '2026-11-19T10:03:00Z', { kind: 'escalation', from: 'implement', state: 'taken' }),
      entry('message', '2026-11-19T10:04:00Z', { role: 'person' }),
    ];
    expect(asksForStarter({ entries })).toEqual([]);
  });

  it('keeps an ask open that the answer entry of an escalation does not list, since that entry closes only what it lists', () => {
    const entries = [
      entry('escalate-1', '2026-11-19T10:01:00Z', { kind: 'escalation', from: 'implement', state: 'taken' }),
      entry('escalate-2', '2026-11-19T10:02:00Z', { kind: 'escalation', from: 'implement' }),
      entry('answer-escalate-1', '2026-11-19T10:03:00Z', {
        kind: 'answer',
        from: 'implement',
        closes: ['escalate-1'],
      }),
    ];
    expect(asksForStarter({ entries }).map((item) => item.key)).toEqual(['escalate-2']);
  });

  it('closes every ask the answer lists before any is marked taken, and keeps one it does not list', () => {
    const entries = [
      entry('escalate-1', '2026-11-19T10:01:00Z', { kind: 'escalation', from: 'implement' }),
      entry('escalate-2', '2026-11-19T10:02:00Z', { kind: 'escalation', from: 'implement' }),
      entry('escalate-3', '2026-11-19T10:02:30Z', { kind: 'escalation', from: 'implement' }),
      entry('answer-escalate-1', '2026-11-19T10:03:00Z', {
        kind: 'answer',
        from: 'implement',
        closes: ['escalate-1', 'escalate-2'],
      }),
    ];
    expect(asksForStarter({ entries }).map((item) => item.key)).toEqual(['escalate-3']);
  });
});
