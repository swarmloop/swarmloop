import { DocumentRepository } from '../../history/documents/document.repository';
import { repositoryDatabase } from '../../history/repository.spec-helpers';
import { RunRepository } from '../../history/runs/run.repository';
import { answered, openQuestions } from '../../steps/shared/questions/answers';
import { recordApproval } from './approval-record';

describe('recordApproval', () => {
  it('puts the question and the answer where a person would, keeping what was there', async () => {
    const db = await repositoryDatabase();
    try {
      const run = await db.app.get(RunRepository).openWaiting('RUN-1', '/target');
      const documents = db.app.get(DocumentRepository);
      await documents.putDocument(run, 'questions', '- Which font?\n');
      await documents.putDocument(run, 'answers', 'question: Which font?\nanswer: Plex\n');

      await recordApproval(documents, run, 'Do you approve the mockup of home?', 'OK');

      expect(openQuestions((await documents.latestBody('RUN-1', 'questions')) ?? '', [])).toEqual([
        'Which font?',
        'Do you approve the mockup of home?',
      ]);
      expect([...answered((await documents.latestBody('RUN-1', 'answers')) ?? '')]).toEqual([
        ['Which font?', 'Plex'],
        ['Do you approve the mockup of home?', 'The planner decided: OK'],
      ]);
    } finally {
      await db.close();
    }
  });
});
