import type { DocumentRepository } from '../../history/documents/document.repository';
import { publishesRepository, storedDeliveries } from './run-delivery';

function documents(bodies: Record<number, string>) {
  const latestDocuments = jest.fn((runIds: number[]) =>
    Promise.resolve(runIds.filter((id) => id in bodies).map((runId) => ({ runId, body: bodies[runId] }))),
  );
  return { repository: { latestDocuments } as unknown as DocumentRepository, latestDocuments };
}

describe('the delivery lists of runs', () => {
  it('reads the list of many runs in one query, and a blank or missing list as none', async () => {
    const { repository, latestDocuments } = documents({
      1: 'web published org/web\ndocs read\n',
      2: ' \n',
      4: 'api publishing\n',
    });

    const lists = await storedDeliveries(repository, [1, 2, 3, 4]);

    expect(latestDocuments).toHaveBeenCalledTimes(1);
    expect(lists.get(1)).toEqual([
      { repo: 'web', state: 'published', project: 'org/web' },
      { repo: 'docs', state: 'read' },
    ]);
    expect(lists.get(2)).toBeNull();
    expect(lists.get(3)).toBeNull();
    expect(lists.get(4)).toEqual([{ repo: 'api', state: 'publishing' }]);
  });

  it('says a run publishes a repository unless its list calls it read or leaves it out, and a run with no list publishes it', () => {
    const list = [
      { repo: 'web', state: 'published' as const },
      { repo: 'docs', state: 'read' as const },
    ];
    expect(publishesRepository(list, 'web')).toBe(true);
    expect(publishesRepository(list, 'docs')).toBe(false);
    expect(publishesRepository(list, 'api')).toBe(false);
    expect(publishesRepository(null, 'web')).toBe(true);
  });
});
