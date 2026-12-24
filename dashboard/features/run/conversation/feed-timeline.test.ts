import { describe, expect, it } from 'vitest';
import type { ConversationView, PlanChatEntry, PlanRevision } from '@contract/backlog/plan-chat';
import { flowView } from '../../../test/fixtures/fixtures';
import { feedTimeline } from './feed-timeline';

const at = (time: string) => `2026-11-15T${time}:00.000Z`;
const entry = (key: string, time: string, role: PlanChatEntry['role'] = 'person'): PlanChatEntry => ({
  key,
  role,
  text: key,
  at: at(time),
  state: 'taken',
});
const revision = (version: number, time: string): PlanRevision => ({
  version,
  reason: 'r',
  summary: 's',
  added: [],
  changed: [],
  dropped: [],
  at: at(time),
});
const conversation = (extra: Partial<ConversationView> = {}): ConversationView => ({
  composer: 'plan' as const,
  replying: false,
  entries: [],
  revisions: [],
  questions: [],
  ...extra,
});

describe('feedTimeline', () => {
  it('orders entries, revisions and questions by time, a question without a time at the update time', () => {
    const flow = flowView({
      updatedAt: at('13:00'),
      items: [
        { kind: 'question', id: 'q1', label: 'q1', answer: '' },
        { kind: 'question', id: 'q2', label: 'q2', answer: '' },
      ],
    });
    const view = conversation({
      revisions: [revision(1, '12:30')],
      questions: [{ kind: 'question', id: 'q1', text: 'q1', answer: '', askedAt: at('12:10') }],
    });
    const rows = feedTimeline(flow, view, [entry('b', '12:40'), entry('a', '12:20')]);
    expect(rows.map((row) => row.key)).toEqual(['question:q1', 'a', 'revision:1', 'b', 'question:q2']);
  });

  it('adds one line per return at its time with its words, and none for a return without words', () => {
    const flow = flowView({
      returns: [
        {
          counter: 'checks',
          count: 2,
          from: 'checks',
          to: 'implement',
          at: at('12:40'),
          words: 'Checks sent it back: lint',
        },
        {
          counter: 'review',
          count: 1,
          from: 'code-review',
          to: 'implement',
          at: at('12:20'),
          words: 'Code review sent it back: quality',
        },
        { counter: 'pipeline', count: 1, from: 'pipeline', to: 'implement', at: at('12:50') },
      ],
    });
    const rows = feedTimeline(flow, conversation(), [entry('between', '12:30')]);
    expect(rows.map((row) => row.key)).toEqual([
      'return:review:code-review:implement',
      'between',
      'return:checks:checks:implement',
    ]);
    expect(rows.map((row) => (row.type === 'info' ? row.sentence : null))).toEqual([
      'Code review sent it back: quality',
      null,
      'Checks sent it back: lint',
    ]);
  });

  it('gives two rebase lines each its own row', () => {
    const rebase = (to: string, time: string) => ({
      counter: 'rebase',
      count: 1,
      from: 'pipeline',
      to,
      at: at(time),
      words: `The target branch moved and the run was rebased; it went on to ${to}`,
    });
    const flow = flowView({ returns: [rebase('implement', '12:20'), rebase('checks', '12:40')] });
    const rows = feedTimeline(flow, conversation(), []);
    expect(rows.map((row) => row.key)).toEqual(['return:rebase:pipeline:implement', 'return:rebase:pipeline:checks']);
  });

  it('adds one relaunch line at its time next to the return lines, and no return', () => {
    const flow = flowView({
      returns: [
        {
          counter: 'checks',
          count: 1,
          from: 'checks',
          to: 'implement',
          at: at('12:20'),
          words: 'Checks sent it back: lint',
        },
      ],
      relaunches: [
        {
          at: at('12:40'),
          reason: 'Rebased onto the epic after input merged',
          phases: ['checks', 'ci'],
          steps: ['checks', 'commit', 'merge-request', 'pipeline'],
          open: false,
        },
      ],
    });
    const rows = feedTimeline(flow, conversation(), []);
    expect(rows.map((row) => row.key)).toEqual(['return:checks:checks:implement', `relaunch:${at('12:40')}`]);
    expect(rows.map((row) => (row.type === 'info' ? row.sentence : null))).toEqual([
      'Checks sent it back: lint',
      'Rebased onto the epic after input merged: checks and CI run again',
    ]);
  });

  it('puts a revision after the reply of its version on a tie, and lists revisions without entries', () => {
    const flow = flowView();
    const view = conversation({ revisions: [revision(1, '12:30')] });
    expect(feedTimeline(flow, view, [entry('reply', '12:30', 'planner')]).map((row) => row.key)).toEqual([
      'reply',
      'revision:1',
    ]);
    expect(feedTimeline(flow, view, []).map((row) => row.type)).toEqual(['revision']);
  });

  it('puts the problem at the update time and the streaming reply last', () => {
    const flow = flowView({
      status: 'failed',
      updatedAt: at('12:00'),
    });
    const rows = feedTimeline(flow, conversation({ replying: true }), [
      entry('late', '12:50'),
      entry('early', '11:00'),
    ]);
    expect(rows.map((row) => row.type)).toEqual(['message', 'problem', 'message', 'streaming']);
  });
});
