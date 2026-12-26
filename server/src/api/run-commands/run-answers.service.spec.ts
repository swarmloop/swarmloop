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
    startDetached: jest.fn().mockResolvedValue({ exitCode: 0, message: 'proj-1 started' }),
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
