import type { RunEntity } from '../../history/entities';
import type { DocumentRepository } from '../../history/documents/document.repository';
import type { Subtask } from '../../contract/steps/subtask';
import type { PlanConversation } from '../../steps/shared/planning/plan-conversation';
import type { OpenedStep } from '../../steps/step-run';
import type { StarterAnswerResult } from '../../agent-result/definitions/starter/answer';
import { SubtaskAsks } from './asks';
import { SubtaskPlannerAnswer } from './planner-answer';

const opened = { run: { key: 'epic' }, startedAt: '2026-01-01T00:00:00.000Z' } as OpenedStep;
const task = { id: 'a' } as Subtask;
const asker = { key: 'epic-a' } as RunEntity;

function asks() {
  const stored = new Map<string, string>();
  const documents = {
    putDocument: async (run: RunEntity, kind: string, body: string) => void stored.set(`${run.key}/${kind}`, body),
  } as unknown as DocumentRepository;
  const conversation = { chat: {}, clock: {} } as unknown as PlanConversation;
  return {
    asks: new SubtaskAsks(documents, {} as never, {} as never, conversation, {} as never, async () => {}),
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
