import 'reflect-metadata';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import type { RunEntity } from '../../history/entities';
import { answered } from '../../steps/shared/questions/answers';
import { readAnsweredQuestions } from '../../steps/shared/questions/question-parts';
import { DocumentRepository } from '../../history/documents/document.repository';
import { RunRepository } from '../../history/runs/run.repository';
import { save } from '../../testing/runs.spec-helpers';
import { seededBoot } from '../runs-boot.spec-helpers';
import { CheckoutRepository } from '../../history/accounts/checkout.repository';
import { RunAnswersService } from './run-answers.service';

const ANSWERS = { answers: [{ kind: 'question', id: 'which limit', body: 'three' }] };

/** A run that waits in research on one question, with a pipeline that says whether it holds the run in flight. */
async function waiting(inFlight: boolean) {
  const root = await mkdtemp(join(tmpdir(), 'swarmloop-run-answers-'));
  const pipeline = {
    startDetached: jest.fn().mockResolvedValue({ kind: 'started' }),
    claimed: () => inFlight,
  };
  const app = await seededBoot(root, pipeline);
  const runs = app.get(RunRepository);
  const documents = app.get(DocumentRepository);
  const run = await save(runs, 'proj-1', 'research', 'waiting');
  await documents.putDocument(run, 'questions', '- which limit\n');
  runs.notify('proj-1');
  return { app, pipeline, documents, answering: app.get(RunAnswersService) };
}

describe('RunAnswersService on a run that is busy', () => {
  it.each([
    ['answers', (answering: RunAnswersService) => answering.answers('proj-1', ANSWERS, 'person')],
    ['fromMessage', (answering: RunAnswersService) => answering.fromMessage('proj-1', 'three', 'person')],
  ])('%s stores the answer of a run in flight and does not start it', async (_name, answer) => {
    const { app, pipeline, documents, answering } = await waiting(true);
    try {
      await answer(answering);

      expect(await documents.latestBody('proj-1', 'answers')).toContain('answer: The person answered: three');
      expect(await documents.latestBody('proj-1', 'answered_questions')).toContain('three');
      expect(pipeline.startDetached).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it.each([
    ['answers', (answering: RunAnswersService) => answering.answers('proj-1', ANSWERS, 'person')],
    ['fromMessage', (answering: RunAnswersService) => answering.fromMessage('proj-1', 'three', 'person')],
  ])('%s saves the answer and starts a waiting run that is not in flight', async (_name, answer) => {
    const { app, pipeline, documents, answering } = await waiting(false);
    try {
      await answer(answering);

      expect(await documents.latestBody('proj-1', 'answers')).toContain('answer: The person answered: three');
      expect(pipeline.startDetached).toHaveBeenCalledWith('proj-1');
    } finally {
      await app.close();
    }
  });
});

describe('RunAnswersService with several open questions', () => {
  it('closes only the question the answer names and leaves the other open (R49)', async () => {
    const { app, documents, answering } = await waiting(false);
    try {
      const run = (await app.get(RunRepository).findRun('proj-1')) as RunEntity;
      await documents.putDocument(run, 'questions', '- which limit\n- which name\n');

      await answering.answers('proj-1', ANSWERS, 'person');

      const stored = answered((await documents.latestBody('proj-1', 'answers')) ?? '');
      expect(stored.get('which limit')).toBe('The person answered: three');
      expect(stored.has('which name')).toBe(false);
    } finally {
      await app.close();
    }
  });
});

describe('RunAnswersService heads an answer with who decided it', () => {
  it.each([
    ['answers', (answering: RunAnswersService) => answering.answers('proj-1', ANSWERS, 'planner')],
    ['fromMessage', (answering: RunAnswersService) => answering.fromMessage('proj-1', 'three', 'planner')],
  ])('%s heads the answer as the planner decided it', async (_name, answer) => {
    const { app, documents, answering } = await waiting(false);
    try {
      await answer(answering);

      expect(await documents.latestBody('proj-1', 'answers')).toContain('answer: The planner decided: three');
      expect(await documents.latestBody('proj-1', 'answered_questions')).not.toBeNull();
    } finally {
      await app.close();
    }
  });

  it('keeps the text of a question that already has an answer when a message answers the others', async () => {
    const { app, documents, answering } = await waiting(false);
    try {
      await documents.putDocument(
        (await app.get(RunRepository).findRun('proj-1')) as RunEntity,
        'questions',
        '- which limit\n- which name\n',
      );
      await documents.putDocument(
        (await app.get(RunRepository).findRun('proj-1')) as RunEntity,
        'answers',
        'question: which limit\nanswer: two\n',
      );

      await answering.fromMessage('proj-1', 'blue', 'planner');

      const stored = answered((await documents.latestBody('proj-1', 'answers')) ?? '');
      expect(stored.get('which limit')).toBe('two');
      expect(stored.get('which name')).toBe('The planner decided: blue');
    } finally {
      await app.close();
    }
  });

  it("writes a person's answer to the answers document and as one answered_questions entry, keeping an earlier answered line", async () => {
    const { app, documents, answering } = await waiting(false);
    try {
      const run = (await app.get(RunRepository).findRun('proj-1')) as RunEntity;
      await documents.putDocument(run, 'answers', 'question: which name\nanswer: blue\n');

      await answering.answers('proj-1', ANSWERS, 'person');

      expect([...answered((await documents.latestBody('proj-1', 'answers')) ?? '')]).toEqual([
        ['which name', 'blue'],
        ['which limit', 'The person answered: three'],
      ]);
      expect(readAnsweredQuestions((await documents.latestBody('proj-1', 'answered_questions')) ?? '')).toEqual([
        {
          asker: 'research',
          decide: 'which limit',
          answer: 'The person answered: three',
          at: expect.any(String),
        },
      ]);
    } finally {
      await app.close();
    }
  });

  it('saves a paste as given, with no head', async () => {
    const { app, documents, answering } = await waiting(false);
    try {
      const run = await save(app.get(RunRepository), 'proj-2', 'requirements', 'waiting');
      await documents.putDocument(run, 'pending', JSON.stringify({ url: 'https://example.test/p' }));

      await answering.fromMessage('proj-2', 'pasted words', 'person');

      expect((await app.get(CheckoutRepository).listPastes('proj-2')).map((paste) => paste.body)).toEqual([
        'pasted words',
      ]);
    } finally {
      await app.close();
    }
  });

  it.each([
    ['answers', (answering: RunAnswersService) => answering.answers('proj-1', ANSWERS, undefined as never)],
    ['fromMessage', (answering: RunAnswersService) => answering.fromMessage('proj-1', 'three', 'robot' as never)],
  ])('%s refuses an answer with no true source before anything is written', async (_name, answer) => {
    const { app, pipeline, documents, answering } = await waiting(false);
    try {
      await expect(answer(answering)).rejects.toThrow('answer source is missing');

      expect(await documents.latestBody('proj-1', 'answers')).toBeNull();
      expect(pipeline.startDetached).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });
});

/** An epic with a part that waits in research on these questions, and a pipeline that starts nothing. */
async function part(questions: string[]) {
  const root = await mkdtemp(join(tmpdir(), 'swarmloop-run-answers-part-'));
  const pipeline = { startDetached: jest.fn().mockResolvedValue({ kind: 'started' }), claimed: () => false };
  const app = await seededBoot(root, pipeline);
  const runs = app.get(RunRepository);
  const documents = app.get(DocumentRepository);
  const epic = await runs.openWaiting('EPIC-1', '/target');
  const child = await runs.openSubtask('EPIC-1-a', epic.id, 'a', epic.startedBy, epic.agents);
  await runs.change(child.key, (row) => {
    row.currentStep = 'research';
    row.status = 'waiting';
  });
  await documents.putDocument(child, 'questions', `${questions.map((line) => `- ${line}`).join('\n')}\n`);
  return { app, pipeline, documents, epic, child, answering: app.get(RunAnswersService) };
}

const body = (id: string) => ({ answers: [{ kind: 'question', id, body: 'three' }] });

describe("RunAnswersService on a planner's answer to the questions of a part", () => {
  it('refuses an answer whose questions are all closed, and writes and starts nothing', async () => {
    const { app, pipeline, documents, answering } = await part(['which limit']);
    try {
      await answering.answers('EPIC-1-a', body('which limit'), 'person');
      pipeline.startDetached.mockClear();

      await expect(answering.answers('EPIC-1-a', body('which limit'), 'planner')).rejects.toThrow(
        'the questions this answer is for are already closed',
      );

      expect(answered((await documents.latestBody('EPIC-1-a', 'answers')) ?? '').get('which limit')).toBe(
        'The person answered: three',
      );
      expect(pipeline.startDetached).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it('counts only for the questions that are still open when some are', async () => {
    const { app, documents, answering } = await part(['which limit', 'which name']);
    try {
      await answering.answers('EPIC-1-a', body('which limit'), 'person');

      await answering.answers(
        'EPIC-1-a',
        {
          answers: [
            { kind: 'question', id: 'which limit', body: 'four' },
            { kind: 'question', id: 'which name', body: 'four' },
          ],
        },
        'planner',
      );

      const stored = answered((await documents.latestBody('EPIC-1-a', 'answers')) ?? '');
      expect(stored.get('which limit')).toBe('The person answered: three');
      expect(stored.get('which name')).toBe('The planner decided: four');
    } finally {
      await app.close();
    }
  });

  it('refuses a planner message when the part has no open question, and takes a person message as today', async () => {
    const { app, answering, pipeline } = await part(['which limit']);
    try {
      await answering.answers('EPIC-1-a', body('which limit'), 'person');
      pipeline.startDetached.mockClear();

      await expect(answering.fromMessage('EPIC-1-a', 'four', 'planner')).rejects.toThrow('already closed');
      expect(pipeline.startDetached).not.toHaveBeenCalled();
      await expect(answering.fromMessage('EPIC-1-a', 'four', 'person')).resolves.toBeDefined();
    } finally {
      await app.close();
    }
  });

  it("closes the epic's copy when the last question it stands for is answered at the part, while the epic waits on its own", async () => {
    const { app, documents, epic, child, answering } = await part(['which limit', 'which name']);
    try {
      const line = 'Subtask a asks: which limit and name (asked 2026-01-01T00:00:00.000Z)';
      await documents.putDocument(epic, 'subtask_questions', `- ${line}\n- own question?\n`);
      await documents.putDocument(
        child,
        'question_record',
        JSON.stringify([{ line, questions: ['which limit', 'which name'], holder: 'person' }]),
      );
      const copies = async () => (await documents.latestBody('EPIC-1', 'subtask_questions')) ?? '';

      await answering.answers('EPIC-1-a', body('which limit'), 'person');
      expect(await copies()).toContain(line);

      await answering.answers('EPIC-1-a', body('which name'), 'planner');
      expect(await copies()).toBe('- own question?\n');
    } finally {
      await app.close();
    }
  });
});
