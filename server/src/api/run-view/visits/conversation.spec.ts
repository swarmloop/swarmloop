import type { DocumentEntity } from '../../../history/entities';
import type { FlowItem } from '../../../contract/api';
import type { PlanChatEntry } from '../../../contract/backlog/plan-chat';
import type { RunOutcome, RunState, StateReason } from '../../../contract/states/run-state';
import { conversationView } from './conversation';

const entry = (key: string, at: string, role: PlanChatEntry['role'] = 'person'): PlanChatEntry => ({
  key,
  role,
  text: key,
  at,
  state: 'taken',
});

const READY = { code: 'READY_TO_MERGE', message: 'ready', on: 'merge' as const };

const view = (
  place: { step: string; split?: boolean },
  state: RunState,
  extra: {
    reason?: StateReason;
    outcome?: RunOutcome;
    documents?: DocumentEntity[];
    parentKey?: string;
    items?: FlowItem[];
    entries?: PlanChatEntry[];
    replying?: boolean;
  } = {},
) =>
  conversationView({
    run: { key: 'proj-1', currentStep: place.step, workspace: null },
    split: place.split ?? false,
    state,
    reason: extra.reason,
    outcome: extra.outcome,
    parentKey: extra.parentKey,
    items: extra.items ?? [],
    log: { entries: extra.entries ?? [], revisions: [] },
    replying: extra.replying ?? false,
    documents: extra.documents,
  });

describe('conversationView', () => {
  it('maps the place of a run to the mode of the message box', () => {
    expect(view({ step: 'plan' }, 'working').composer).toBe('plan');
    expect(view({ step: 'implement' }, 'working').composer).toBe('amend');
    expect(view({ step: 'implement', split: true }, 'working').composer).toBe('add-tasks');
    expect(view({ step: 'done' }, 'waiting', { reason: READY }).composer).toBe('reopen');
    expect(view({ step: 'implement' }, 'stopped').composer).toBe('reopen');
    expect(view({ step: 'done' }, 'done', { outcome: 'merged' }).composer).toBe('follow-up');
    expect(view({ step: 'done' }, 'done', { outcome: 'closed' }).composer).toBe('follow-up');
  });

  it('shows a message that answers open questions as a message to the plan', () => {
    const items: FlowItem[] = [{ kind: 'question', id: 'q1', label: 'Which limit?', answer: '' }];
    const shown = view({ step: 'research' }, 'waiting', { items });
    expect(shown.composer).toBe('plan');
    expect(shown.questions).toEqual([{ kind: 'question', id: 'q1', text: 'Which limit?', answer: '' }]);
  });

  it('shows the composer of its place once every open item carries its answer', () => {
    const items: FlowItem[] = [{ kind: 'question', id: 'q1', label: 'Which limit?', answer: 'three' }];
    expect(view({ step: 'implement' }, 'waiting', { items }).composer).toBe('amend');
  });

  it("goes to the task's planner on a subtask and to the epic's planner once it merged", () => {
    const shown = view({ step: 'implement' }, 'working', { parentKey: 'epic-1' });
    expect(shown.composer).toBe('subtask');
    expect(shown.parentKey).toBe('epic-1');
    expect(view({ step: 'done' }, 'done', { outcome: 'merged', parentKey: 'epic-1' }).composer).toBe('epic');
    expect(view({ step: 'implement' }, 'working')).not.toHaveProperty('parentKey');
  });

  it('lists the entries in the order of their time and says when the planner replies', () => {
    const entries = [
      entry('second', '2026-01-01T00:00:02.000Z', 'planner'),
      entry('first', '2026-01-01T00:00:01.000Z'),
    ];
    const shown = view({ step: 'plan' }, 'working', { entries, replying: true });
    expect(shown.entries.map((item) => item.key)).toEqual(['first', 'second']);
    expect(shown.replying).toBe(true);
    expect(view({ step: 'plan' }, 'working').replying).toBe(false);
  });

  it('shows the files of an entry with the route that opens each', () => {
    const file = { id: 'shot.png', name: 'shot.png', size: 3 };
    const entries = [
      { ...entry('with', '2026-01-01T00:00:01.000Z'), attachments: [file] },
      entry('without', '2026-01-01T00:00:02.000Z'),
    ];
    const shown = view({ step: 'plan' }, 'working', { entries }).entries;
    expect(shown[0].attachments).toEqual([{ ...file, path: '/files/proj-1/attachments/shot.png' }]);
    expect(shown[1]).not.toHaveProperty('attachments');
  });

  it('gives each question the time it was asked', () => {
    const parts = { decide: 'd', sides: [], full: 'f', askedAt: '2026-01-01T12:25:00.000Z' };
    const documents = [
      { kind: 'questions', body: '["Which limit?"]', createdAt: '2026-01-01T10:00:00.000Z' },
      { kind: 'questions', body: '["Which limit?","Other"]', createdAt: '2026-01-01T11:00:00.000Z' },
      { kind: 'plan', body: 'Which limit?', createdAt: '2026-01-01T13:00:00.000Z' },
    ] as DocumentEntity[];
    const items: FlowItem[] = [
      { kind: 'question', id: 'q1', label: 'Timed', answer: '', parts },
      { kind: 'question', id: 'Which limit?\nmore', label: 'Which limit?', answer: '' },
      { kind: 'question', id: 'Unknown', label: 'Unknown', answer: '' },
    ];
    const shown = view({ step: 'research' }, 'waiting', { items, documents });
    expect(shown.questions.map((question) => question.askedAt)).toEqual([
      '2026-01-01T12:25:00.000Z',
      '2026-01-01T11:00:00.000Z',
      undefined,
    ]);
    expect(shown.questions[2]).not.toHaveProperty('askedAt');
  });
});
