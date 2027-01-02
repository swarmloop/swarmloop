import type { RunEntity } from '../../history/entities';
import type { DocumentRepository } from '../../history/documents/document.repository';
import type { Subtask } from '../../contract/steps/subtask';
import type { PlanConversation } from '../../steps/shared/planning/plan-conversation';
import type { OpenedStep } from '../../steps/step-run';
import type { StarterAnswerResult } from '../../agent-result/definitions/starter/answer';
import type { StartGate } from '../commands/start-gate';
import { SubtaskAsks } from './asks';
import { SubtaskPlannerAnswer } from './planner-answer';
import { ARTIFACTS } from '../../steps/contract/artifacts';
import type { PartStart } from '../../steps/contract/artifacts-split';
import { closedRefusal } from '../../steps/shared/questions/part-asks';

const opened = { run: { key: 'epic' }, startedAt: '2026-01-01T00:00:00.000Z' } as OpenedStep;
const task = { id: 'a' } as Subtask;
const asker = { key: 'epic-a' } as RunEntity;

function asks(gate: Partial<StartGate> = {}, commands: object = {}) {
  const stored = new Map<string, string>();
  const documents = {
    putDocument: async (run: RunEntity, kind: string, body: string) => void stored.set(`${run.key}/${kind}`, body),
    latestBody: async (key: string, kind: string) => stored.get(`${key}/${kind}`) ?? null,
  } as unknown as DocumentRepository;
  const conversation = { chat: {}, clock: {} } as unknown as PlanConversation;
  return {
    asks: new SubtaskAsks(documents, commands as never, gate as StartGate, conversation, {} as never, async () => {}),
    stored,
  };
}

const answered = (given: StarterAnswerResult) =>
  jest.spyOn(SubtaskPlannerAnswer.prototype, 'askAbout').mockResolvedValue(given);

describe('SubtaskAsks askAbout', () => {
  afterEach(() => jest.restoreAllMocks());

  it('stores the tasks an answer tells the asking run to wait for as its needs, and gives the decision', async () => {
    answered({ decision: ' Wait for the writers. ', waitFor: [{ id: 'b', what: 'the writers' }] });
    const { asks: found, stored } = asks();

    expect(await found.askAbout(opened, task, 'question', 'contract', asker)).toBe('Wait for the writers.');

    expect(stored.get('epic-a/needs')).toBe('needs:\n- b: the writers\n');
  });

  it('stores no needs for an answer with no tasks to wait for, or when no run asked', async () => {
    const { asks: found, stored } = asks();
    answered({ decision: 'Build it here.' });
    await found.askAbout(opened, task, 'question', 'contract', asker);
    answered({ decision: 'Wait.', waitFor: [{ id: 'b', what: 'the writers' }] });
    await found.askAbout(opened, task, 'question', 'contract');

    expect([...stored.keys()]).toEqual([]);
  });
});

describe('SubtaskAsks rerun', () => {
  const part = { key: 'epic-a', currentStep: 'implement' } as RunEntity;

  it('keeps the answers and the cleared needs when a halt ends the wait of an accepted resume', async () => {
    const halt = new Error('the step is halted');
    const gate: Partial<StartGate> = {
      stopped: async () => false,
      resume: async (_run, request) => {
        request.onAccepted?.();
        throw halt;
      },
    };
    const { asks: found, stored } = asks(gate);
    stored.set('epic-a/needs', 'needs:\n- b: the writers\n');

    await expect(found.rerun(part, ['Use the writers.'])).rejects.toBe(halt);

    expect(stored.get('epic-a/needs')).toBe('');
    expect(stored.get('epic-a/handoff')).toContain('Use the writers.');
  });

  it('puts the needs and the handoff back when the resume was never accepted', async () => {
    const gate: Partial<StartGate> = {
      stopped: async () => false,
      resume: async () => {
        throw new Error('the command was not taken');
      },
    };
    const { asks: found, stored } = asks(gate);
    stored.set('epic-a/needs', 'needs:\n- b: the writers\n');

    await expect(found.rerun(part, ['Use the writers.'])).rejects.toThrow('the command was not taken');

    expect(stored.get('epic-a/needs')).toBe('needs:\n- b: the writers\n');
    expect(stored.get('epic-a/handoff')).toBe('');
  });
});

describe('SubtaskAsks sendHeld', () => {
  const part = { key: 'epic-a', currentStep: 'research', status: 'waiting' } as RunEntity;
  const held: PartStart = {
    type: 'answer',
    key: 'subtask-answer-1',
    by: 'planner',
    level: null,
    answers: [{ kind: 'question', id: 'Which?', body: 'x' }],
  };

  it('drops a held planner answer whose questions closed meanwhile, without an error', async () => {
    const submit = jest.fn().mockRejectedValue(closedRefusal());
    const { asks: found, stored } = asks({}, { submit });
    stored.set(`epic-a/${ARTIFACTS.partStart.kind}`, ARTIFACTS.partStart.format(held));

    await expect(found.sendHeld(opened.run, task, part)).resolves.toBe('sent');

    expect(submit).toHaveBeenCalledTimes(1);
    expect(stored.get(`epic-a/${ARTIFACTS.partStart.kind}`)).toBe('');
  });

  it('raises any other refusal of the held answer and keeps the record', async () => {
    const { asks: found, stored } = asks({}, { submit: jest.fn().mockRejectedValue(new Error('boom')) });
    stored.set(`epic-a/${ARTIFACTS.partStart.kind}`, ARTIFACTS.partStart.format(held));

    await expect(found.sendHeld(opened.run, task, part)).rejects.toThrow('boom');

    expect(stored.get(`epic-a/${ARTIFACTS.partStart.kind}`)).not.toBe('');
  });

  it('keeps a held answer held, and submits nothing, for a part that was stopped since', async () => {
    const submit = jest.fn();
    const { asks: found, stored } = asks({}, { submit });
    stored.set(`epic-a/${ARTIFACTS.partStart.kind}`, ARTIFACTS.partStart.format(held));

    await found.sendHeld(opened.run, task, { ...part, status: 'stopped' });

    expect(submit).not.toHaveBeenCalled();
    expect(stored.get(`epic-a/${ARTIFACTS.partStart.kind}`)).not.toBe('');
  });
});
