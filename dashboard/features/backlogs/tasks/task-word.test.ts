import { describe, expect, it } from 'vitest';
import { task } from '../../../test/fixtures/backlog-fixtures';
import { taskWord } from './task-word';

type RunOf = NonNullable<ReturnType<typeof task>['run']>;
const run = (state: RunOf['state'], stateReason: RunOf['stateReason'] = null): RunOf => ({
  state,
  stateReason,
  outcome: null,
});

describe('taskWord', () => {
  it('shows the own word of a failed run', () => {
    const word = taskWord(task({ status: 'running', run: run('failed', { code: 'STEP_FAILED', message: 'x' }) }));
    expect(word.word).toBe('Failed');
  });

  it('shows the planner hold of a run that waits on a git rule', () => {
    const reason = { code: 'GIT_RULES', message: 'a rule refuses it', on: 'planner' as const };
    const word = taskWord(task({ status: 'running', run: run('waiting', reason) }));
    expect(word).toMatchObject({ word: 'Waiting for the planner', tone: 'working' });
  });

  it('shows Waiting for you for a run that waits on a person', () => {
    const word = taskWord(task({ status: 'running', run: run('waiting', { code: 'NEEDS_ANSWERS', message: 'x' }) }));
    expect(word).toMatchObject({ word: 'Waiting for you', tone: 'person' });
  });

  it('shows the task own word for a run that waits for its subtasks, which moves by itself', () => {
    const reason = { code: 'SUBTASKS_RUNNING', message: 'x', on: 'run' as const };
    const word = taskWord(task({ status: 'running', run: run('waiting', reason) }));
    expect(word.word).toBe('Working');
  });

  it('shows the own word of a task with no run', () => {
    expect(taskWord(task({ status: 'waiting', run: null })).word).toBe('Waiting to start');
  });
});
