import type { RunOutcome, RunState, StateReason } from '../../contract/states/run-state';
import { messageTurn, waitingItems, type MessageTurn } from './plan-chat-route';

const READY: StateReason = { code: 'READY_TO_MERGE', message: 'ready', on: 'merge' };
const SPEND: StateReason = { code: 'SPEND_LIMIT', message: 'limit', on: 'person' };
const MERGED = { outcome: 'merged' } as const;
const CLOSED = { outcome: 'closed' } as const;

const turn = (
  place: { step: string; split?: boolean; workspace?: string | null },
  state: RunState,
  extra: { parentKey?: string; openItems?: number; reason?: StateReason; outcome?: RunOutcome } = {},
): MessageTurn =>
  messageTurn(
    { currentStep: place.step, workspace: place.workspace ?? null },
    { state, openItems: 0, split: place.split ?? false, ...extra },
  );

describe('messageTurn', () => {
  it('routes a subtask by its own state: planning, answer, amend and reopen like any run', () => {
    expect(turn({ step: 'plan' }, 'working', { parentKey: 'p-1' })).toBe('planning');
    expect(turn({ step: 'implement' }, 'waiting', { parentKey: 'p-1', openItems: 1 })).toBe('answer');
    expect(turn({ step: 'implement' }, 'working', { parentKey: 'p-1' })).toBe('amend');
    expect(turn({ step: 'implement', split: true }, 'working', { parentKey: 'p-1' })).toBe('amend');
    expect(turn({ step: 'checks' }, 'failed', { parentKey: 'p-1' })).toBe('reopen');
  });

  it('sends the message of an ended subtask to its parent', () => {
    expect(turn({ step: 'done' }, 'done', { ...MERGED, parentKey: 'p-1' })).toBe('to-parent');
    expect(turn({ step: 'done' }, 'done', { ...CLOSED, parentKey: 'p-1' })).toBe('to-parent');
    expect(turn({ step: 'done', workspace: 'removed' }, 'waiting', { reason: READY, parentKey: 'p-1' })).toBe(
      'to-parent',
    );
  });

  it('refuses a merged, closed or removed run with a follow-up', () => {
    expect(turn({ step: 'done' }, 'done', MERGED)).toBe('follow-up');
    expect(turn({ step: 'done' }, 'done', CLOSED)).toBe('follow-up');
    expect(turn({ step: 'done', workspace: 'removed' }, 'waiting', { reason: READY })).toBe('follow-up');
  });

  it('takes a message as the answer while questions wait for the person', () => {
    expect(turn({ step: 'research' }, 'waiting', { openItems: 2 })).toBe('answer');
    expect(turn({ step: 'implement', split: true }, 'waiting', { openItems: 1 })).toBe('answer');
  });

  it('takes a message as the answer while the run works and an open item waits', () => {
    expect(turn({ step: 'research' }, 'working', { openItems: 2 })).toBe('answer');
    expect(turn({ step: 'implement' }, 'working', { openItems: 1 })).toBe('answer');
    expect(turn({ step: 'implement', split: true }, 'working', { openItems: 1 })).toBe('answer');
  });

  it('never takes a message as the answer while no open item waits for its answer', () => {
    expect(turn({ step: 'research' }, 'working', { openItems: 0 })).toBe('planning');
    expect(turn({ step: 'implement' }, 'working', { openItems: 0 })).toBe('amend');
    expect(turn({ step: 'implement', split: true }, 'waiting', { openItems: 0 })).toBe('add-tasks');
  });

  it('counts only the items that wait for their answer', () => {
    expect(waitingItems([{ answer: 'yes' }, { answer: '  ' }, { answer: '' }])).toBe(2);
  });

  it('gives planning from requirements to plan-improve, also for a run stopped, failed or waiting on a person there', () => {
    for (const step of ['requirements', 'prepare', 'research', 'plan', 'plan-improve']) {
      expect(turn({ step }, 'working')).toBe('planning');
    }
    expect(turn({ step: 'plan' }, 'stopped')).toBe('planning');
    expect(turn({ step: 'research' }, 'failed')).toBe('planning');
    expect(turn({ step: 'plan-improve' }, 'waiting', { reason: SPEND })).toBe('planning');
  });

  it('amends the plan of a run that does not split once implement started', () => {
    for (const step of ['implement', 'checks', 'code-review', 'pipeline']) {
      expect(turn({ step }, 'working')).toBe('amend');
    }
  });

  it('adds tasks to a split run once implement started', () => {
    expect(turn({ step: 'implement', split: true }, 'working')).toBe('add-tasks');
  });

  it('reopens a run that waits on its merge, a stopped or failed run, or one that waits on a person, after implement started', () => {
    expect(turn({ step: 'done' }, 'waiting', { reason: READY })).toBe('reopen');
    expect(turn({ step: 'implement' }, 'stopped')).toBe('reopen');
    expect(turn({ step: 'checks', split: true }, 'failed')).toBe('reopen');
    expect(turn({ step: 'code-review' }, 'waiting', { reason: SPEND })).toBe('reopen');
  });
});
