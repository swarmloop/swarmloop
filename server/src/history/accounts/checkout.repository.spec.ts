import type { LiveChange } from '../../live/change';
import { LiveHub } from '../../live/live.hub';
import { CheckoutRepository } from './checkout.repository';
import { DocumentRepository } from '../documents/document.repository';
import { repositoryDatabase } from '../repository.spec-helpers';
import { RunRepository } from '../runs/run.repository';
import { storedState } from '../run-state';

describe('CheckoutRepository', () => {
  it('creates, reads and updates checkouts and pastes while preserving deny path ordering', async () => {
    const db = await repositoryDatabase();
    try {
      const checkouts = db.app.get(CheckoutRepository);
      await checkouts.saveCheckout('project', '/first');
      const [checkout] = await checkouts.listCheckouts();
      expect(checkout).toEqual(expect.objectContaining({ name: 'project', path: '/first' }));
      await checkouts.saveCheckout('project', '/updated');
      expect(await checkouts.listCheckouts()).toEqual([{ ...checkout, path: '/updated' }]);
      await checkouts.savePaste('run-1', 'https://example.test/paste', 'first');
      const [paste] = await checkouts.listPastes('run-1');
      expect(paste.body).toBe('first');
      await checkouts.savePaste('run-1', 'https://example.test/paste', 'updated');
      expect(await checkouts.listPastes('run-1')).toEqual([{ ...paste, body: 'updated' }]);
    } finally {
      await db.close();
    }
  });

  it('tells the live hub the run that got a paste, as a document of the paste kind', async () => {
    const db = await repositoryDatabase();
    try {
      const heard: LiveChange[] = [];
      db.app.get(LiveHub).onChanged((change) => heard.push(change));
      await db.app.get(CheckoutRepository).savePaste('run-1', 'https://example.test/paste', 'first');
      expect(heard).toEqual([{ kind: 'document', key: 'run-1', document: 'paste' }]);
    } finally {
      await db.close();
    }
  });

  it('stores an origin with the checkout: null before, kept by a save without one, and an empty one for no remote', async () => {
    const db = await repositoryDatabase();
    try {
      const checkouts = db.app.get(CheckoutRepository);
      expect(await checkouts.originOf('project')).toBeNull();
      await checkouts.saveCheckout('project', '/first');
      expect(await checkouts.originOf('project')).toBeNull();
      await checkouts.saveCheckout('project', '/first', 'https://host.test/g/project.git');
      await checkouts.saveCheckout('project', '/moved');
      expect(await checkouts.originOf('project')).toBe('https://host.test/g/project.git');
      await checkouts.saveCheckout('local', '/local', '');
      expect(await checkouts.originOf('local')).toBe('');
    } finally {
      await db.close();
    }
  });

  it('finds the folder of a checkout by name: under the checkouts root, as stored when absolute, null when unknown', async () => {
    const db = await repositoryDatabase({ CHECKOUTS_ROOT: '/srv/checkouts' });
    try {
      const checkouts = db.app.get(CheckoutRepository);
      await checkouts.saveCheckout('legacy', 'legacy-app');
      await checkouts.saveCheckout('elsewhere', '/data/elsewhere');
      expect(await checkouts.pathOf('legacy')).toBe('/srv/checkouts/legacy-app');
      expect(await checkouts.pathOf('elsewhere')).toBe('/data/elsewhere');
      expect(await checkouts.pathOf('unknown')).toBeNull();
    } finally {
      await db.close();
    }
  });

  it('stores the state with a paste: a pending paste waits for a person until it is saved', async () => {
    const db = await repositoryDatabase();
    try {
      const runs = db.app.get(RunRepository);
      const url = 'https://example.test/paste';
      const run = await runs.openWaiting('run-1', '/target');
      await db.app.get(DocumentRepository).putDocument(run, 'pending', JSON.stringify({ url }));
      const read = async () => storedState((await runs.findRun('run-1'))!).reason?.code ?? null;
      expect(await read()).toBe('NEEDS_ANSWERS');
      await db.app.get(CheckoutRepository).savePaste('run-1', url, 'body');
      expect(await read()).toBeNull();
    } finally {
      await db.close();
    }
  });
});
