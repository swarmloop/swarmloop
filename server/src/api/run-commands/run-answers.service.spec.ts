import 'reflect-metadata';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { refusedAsBusy } from '../../history/commands/run-busy';
import { DocumentRepository } from '../../history/documents/document.repository';
import { RunRepository } from '../../history/runs/run.repository';
import { save } from '../../testing/runs.spec-helpers';
import { seededBoot } from '../runs-boot.spec-helpers';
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
    ['answers', (answering: RunAnswersService) => answering.answers('proj-1', ANSWERS)],
    ['fromMessage', (answering: RunAnswersService) => answering.fromMessage('proj-1', 'three')],
  ])('%s refuses a run in flight before anything is written', async (_name, answer) => {
    const { app, pipeline, documents, answering } = await waiting(true);
    try {
      const refused = await answer(answering).catch((error: unknown) => error);

      expect(refusedAsBusy(refused)).toBe(true);
      expect(await documents.latestBody('proj-1', 'answers')).toBeNull();
      expect(await documents.latestBody('proj-1', 'answered_questions')).toBeNull();
      expect(pipeline.startDetached).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it.each([
    ['answers', (answering: RunAnswersService) => answering.answers('proj-1', ANSWERS)],
    ['fromMessage', (answering: RunAnswersService) => answering.fromMessage('proj-1', 'three')],
  ])('%s saves the answer and starts a waiting run that is not in flight', async (_name, answer) => {
    const { app, pipeline, documents, answering } = await waiting(false);
    try {
      await answer(answering);

      expect(await documents.latestBody('proj-1', 'answers')).toContain('answer: three');
      expect(pipeline.startDetached).toHaveBeenCalledWith('proj-1');
    } finally {
      await app.close();
    }
  });
});
