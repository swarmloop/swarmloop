import { CONTRACT_KIND, SUBTASKS_KIND, type Subtask } from '../../../contract/steps/subtask';
import { DocumentRepository } from '../../../history/documents/document.repository';
import { repositoryDatabase } from '../../../history/repository.spec-helpers';
import { RunRepository } from '../../../history/runs/run.repository';
import { ARTIFACTS } from '../../contract/artifacts';
import type { AnsweredQuestion } from '../questions/question-parts';
import { readExchangeFacts } from './exchange-facts';

const AT = '2026-12-24T10:00:00.000Z';

function task(id: string, files: string[]): Subtask {
  return { id, title: id, description: '', depends: [], files, proof: '', status: 'running' };
}

function entry(asker: string, decide: string, answer: string): AnsweredQuestion {
  return { asker, decide, answer, at: AT };
}

describe('readExchangeFacts', () => {
  it("gives a subtask the parent's contract and tasks, and its own record with its epic's entries", async () => {
    const db = await repositoryDatabase();
    try {
      const runs = db.app.get(RunRepository);
      const documents = db.app.get(DocumentRepository);
      const parent = await runs.openWaiting('EPIC-1', '/target');
      const part = await runs.openSubtask('EPIC-1-t1', parent.id, 't1');
      const tasks = [task('t1', ['server/a.ts']), task('t2', ['server/b.ts'])];
      const own = entry('implement', 'Own question?', 'own');
      const above = entry('subtask:t1', 'Part question?', 'mine');
      await documents.putDocument(parent, CONTRACT_KIND, '- api (owner t2): ids');
      await documents.putDocument(parent, SUBTASKS_KIND, JSON.stringify(tasks));
      await documents.putDocument(parent, ARTIFACTS.repos.kind, 'web\napi');
      await documents.putDocument(part, 'answered_questions', ARTIFACTS.answeredQuestions.format([own]));
      await documents.putDocument(
        parent,
        'answered_questions',
        ARTIFACTS.answeredQuestions.format([above, entry('subtask:t2', 'Other part?', 'theirs')]),
      );

      expect(await readExchangeFacts(documents, part, parent)).toEqual({
        contract: '- api (owner t2): ids',
        record: [own, above],
        tasks,
        repos: ['web', 'api'],
      });
    } finally {
      await db.close();
    }
  });

  it('gives a top run no contract and no tasks, and its own record', async () => {
    const db = await repositoryDatabase();
    try {
      const run = await db.app.get(RunRepository).openWaiting('RUN-1', '/target');
      const documents = db.app.get(DocumentRepository);
      const own = entry('plan', 'Which font?', 'Plex');
      await documents.putDocument(run, 'answered_questions', ARTIFACTS.answeredQuestions.format([own]));

      expect(await readExchangeFacts(documents, run, null)).toEqual({
        contract: null,
        record: [own],
        tasks: [],
        repos: [],
      });
    } finally {
      await db.close();
    }
  });
});
