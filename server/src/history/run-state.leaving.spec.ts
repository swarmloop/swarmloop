import { actionsFor } from '../contract/commands/run-actions';
import { REASON } from '../contract/states/run-state';
import { liveState, storedState } from './run-state';

type Row = Parameters<typeof liveState>[0];

const leaving = { command: 'replay', step: 'implement' };

const rows: Record<string, Row> = {
  working: { status: 'running', currentStep: 'implement', state: 'working', stateReason: null },
  waiting: {
    status: 'waiting',
    currentStep: 'implement',
    state: 'waiting',
    stateReason: JSON.stringify({ code: 'ASKS_PLANNER', message: 'Waiting for its planner.', on: 'planner' }),
  },
  stopped: {
    status: 'stopped',
    currentStep: 'implement',
    state: 'stopped',
    stateReason: JSON.stringify({ code: REASON.stopped, message: 'Stopped by a person', by: 'ana' }),
  },
};

describe('liveState with a command that waits for its running step', () => {
  it.each(Object.keys(rows))('reads a %s run as working, with the sentence, and offers only Stop', (name) => {
    const view = liveState(rows[name], { queued: true, leaving });

    expect(view).toEqual({
      state: 'working',
      reason: {
        code: REASON.leaving,
        message: 'Replay waits for the running implement step to end.',
      },
      outcome: null,
    });
    expect(actionsFor(view.state, view.reason?.code ?? null)).toEqual(['stop']);
  });

  it('says Docker did not answer and gives the next try when Docker is silent', () => {
    const retryAt = '2026-12-28T10:00:05.000Z';
    const view = liveState(rows.stopped, { leaving: { ...leaving, command: 'remove', retryAt } });

    expect(view.reason?.message).toBe(
      `Remove waits for the running implement step to end. Docker did not answer; it is tried again at ${retryAt}.`,
    );
  });

  it('stores nothing: the row keeps its state and the stored state reads as before', () => {
    const row = { ...rows.waiting };

    liveState(row, { leaving });

    expect(row).toEqual(rows.waiting);
    expect(storedState(row).state).toBe('waiting');
  });

  it('reads the stored state when no command waits', () => {
    expect(liveState(rows.stopped, { leaving: null })).toEqual(storedState(rows.stopped));
  });
});
