import { DocumentRepository } from '../../history/documents/document.repository';
import { repositoryDatabase } from '../../history/repository.spec-helpers';
import { RunRepository } from '../../history/runs/run.repository';
import { answered, openQuestions } from '../../steps/shared/questions/answers';
import { readAnsweredQuestions } from '../../steps/shared/questions/question-parts';
import { recordApproval } from './approval-record';

const AT = '2026-12-24T10:00:00.000Z';
const MOCKUP = { from: 'plan', text: 'Do you approve the mockup of home?' };

describe('recordApproval', () => {
  it('puts the question and the answer where a person would, keeping what was there', async () => {
    const db = await repositoryDatabase();
    try {
      const run = await db.app.get(RunRepository).openWaiting('RUN-1', '/target');
      const documents = db.app.get(DocumentRepository);
      await documents.putDocument(run, 'questions', '- Which font?\n');
      await documents.putDocument(run, 'answers', 'question: Which font?\nanswer: Plex\n');

      await recordApproval(documents, run, MOCKUP, 'OK', AT);

      expect(openQuestions((await documents.latestBody('RUN-1', 'questions')) ?? '', [])).toEqual([
        'Which font?',
        'Do you approve the mockup of home?',
      ]);
      expect([...answered((await documents.latestBody('RUN-1', 'answers')) ?? '')]).toEqual([
        ['Which font?', 'Plex'],
        ['Do you approve the mockup of home?', 'The planner decided: OK'],
      ]);
      expect(readAnsweredQuestions((await documents.latestBody('RUN-1', 'answered_questions')) ?? '')).toEqual([
        { asker: 'plan', decide: 'Do you approve the mockup of home?', answer: 'The planner decided: OK', at: AT },
      ]);
    } finally {
      await db.close();
    }
  });

  it("records a part's approved answer under the part's asker and the images the question shows", async () => {
    const db = await repositoryDatabase();
    try {
      const runs = db.app.get(RunRepository);
      const documents = db.app.get(DocumentRepository);
      const epic = await runs.openWaiting('EPIC-1', '/target');
      const part = await runs.openSubtask('EPIC-1-a2', epic.id, 'a2');
      const question = { ...MOCKUP, attachments: [{ id: 'u1', name: 'home.png', size: 1, path: 'shots/home.png' }] };

      await recordApproval(documents, part, question, 'OK', AT);

      expect(readAnsweredQuestions((await documents.latestBody('EPIC-1-a2', 'answered_questions')) ?? '')).toEqual([
        {
          asker: 'subtask:a2',
          decide: 'Do you approve the mockup of home?',
          answer: 'The planner decided: OK',
          at: AT,
          images: 'shots/home.png',
        },
      ]);
    } finally {
      await db.close();
    }
  });
});
