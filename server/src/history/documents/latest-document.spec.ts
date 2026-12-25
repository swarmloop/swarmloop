import { DataSource } from 'typeorm';
import { measureStatements } from '../../testing/query-count.spec-helpers';
import { queryPlan } from '../database/query-plan.spec-helpers';
import { DocumentEntity } from '../entities';
import { repositoryDatabase } from '../repository.spec-helpers';
import { RunRepository } from '../runs/run.repository';
import { DocumentRepository } from './document.repository';
import { latestNonEmptyOfKind } from './latest-document';

describe('latestNonEmptyOfKind', () => {
  it('gives the latest non-blank document of the kind of each run, leaves out a run whose latest one is blank and ignores other kinds', async () => {
    const db = await repositoryDatabase();
    try {
      const documents = db.app.get(DocumentRepository);
      const runs = db.app.get(RunRepository);
      const cleared = await runs.openWaiting('run-1', '/target');
      const marked = await runs.openWaiting('run-2', '/target');
      const replaced = await runs.openWaiting('run-3', '/target');
      await documents.putDocument(cleared, 'stop_cleanup', 'implement');
      await documents.putDocument(cleared, 'stop_cleanup', '');
      await documents.putDocument(marked, 'stop_cleanup', 'research');
      await documents.putDocument(marked, 'error', 'boom');
      await documents.putDocument(replaced, 'stop_cleanup', 'plan');
      await documents.putDocument(replaced, 'stop_cleanup', 'review');
      await documents.putDocument(replaced, 'research', 'not a cleanup');

      const found = await latestNonEmptyOfKind(db.app.get(DataSource).getRepository(DocumentEntity), 'stop_cleanup');

      expect(found.map(({ runId, body }) => [runId, body])).toEqual([
        [marked.id, 'research'],
        [replaced.id, 'review'],
      ]);
    } finally {
      await db.close();
    }
  });

  it('reads the stop clean-up documents by their own index, with no scan of documents', async () => {
    const db = await repositoryDatabase();
    try {
      const run = await db.app.get(RunRepository).openWaiting('run-1', '/target');
      await db.app.get(DocumentRepository).putDocument(run, 'stop_cleanup', 'implement');
      const dataSource = db.app.get(DataSource);

      const { counted } = await measureStatements(dataSource, () =>
        latestNonEmptyOfKind(dataSource.getRepository(DocumentEntity), 'stop_cleanup'),
      );
      expect(counted).toHaveLength(1);
      const plan = await queryPlan(dataSource, counted[0].text, counted[0].values);

      expect(plan.indexes).toContain('IDX_documents_stop_cleanup');
      expect(plan.sequentialScans).not.toContain('documents');
    } finally {
      await db.close();
    }
  });
});
