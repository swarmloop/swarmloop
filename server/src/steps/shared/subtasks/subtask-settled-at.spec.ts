import type { RunEntity } from '../../../history/entities';
import { settledAt } from './subtask-settled-at';

const parent = { id: 7, key: 'P-1' } as RunEntity;

type Version = { createdAt: string; statuses: Record<string, string> };

function body(statuses: Record<string, string>): string {
  const tasks = Object.entries(statuses).map(([id, status]) => ({
    id,
    title: id,
    description: '',
    files: [],
    proof: '',
    depends: [],
    status,
  }));
  return `${JSON.stringify(tasks)}\n`;
}

/** The stored versions of the list, oldest first, and how many times they were read. */
function reads(versions: Version[]) {
  const read = jest.fn(() =>
    Promise.resolve(versions.map((item) => ({ body: body(item.statuses), createdAt: item.createdAt }))),
  );
  return { revisionsOfKind: read };
}

describe('settledAt', () => {
  it('gives the time of the first task list that holds the task as merged, with no read of its run', async () => {
    const documents = reads([
      { createdAt: '2026-01-01T00:00:00.000Z', statuses: { b: 'waiting' } },
      { createdAt: '2026-01-01T00:05:00.000Z', statuses: { b: 'merged' } },
      { createdAt: '2026-01-01T00:09:00.000Z', statuses: { b: 'merged' } },
    ]);

    expect((await settledAt(documents, parent, ['b'])).get('b')).toBe('2026-01-01T00:05:00.000Z');
  });

  it('gives the time a skipped task was first listed as skipped', async () => {
    const documents = reads([
      { createdAt: '2026-01-01T00:00:00.000Z', statuses: { b: 'waiting' } },
      { createdAt: '2026-01-01T00:02:00.000Z', statuses: { b: 'skipped' } },
    ]);

    expect((await settledAt(documents, parent, ['b'])).get('b')).toBe('2026-01-01T00:02:00.000Z');
  });

  it('gives null for a task that is not settled or not listed', async () => {
    const times = await settledAt(
      reads([{ createdAt: '2026-01-01T00:00:00.000Z', statuses: { b: 'waiting' } }]),
      parent,
      ['b', 'zzz'],
    );

    expect([...times]).toEqual([
      ['b', null],
      ['zzz', null],
    ]);
  });

  it('answers for several tasks from one read of the versions', async () => {
    const documents = reads([
      { createdAt: '2026-01-01T00:00:00.000Z', statuses: { a: 'waiting', b: 'waiting', c: 'waiting' } },
      { createdAt: '2026-01-01T00:03:00.000Z', statuses: { a: 'merged', b: 'waiting', c: 'waiting' } },
      { createdAt: '2026-01-01T00:07:00.000Z', statuses: { a: 'merged', b: 'skipped', c: 'waiting' } },
    ]);

    const times = await settledAt(documents, parent, ['a', 'b', 'c']);

    expect([...times]).toEqual([
      ['a', '2026-01-01T00:03:00.000Z'],
      ['b', '2026-01-01T00:07:00.000Z'],
      ['c', null],
    ]);
    expect(documents.revisionsOfKind).toHaveBeenCalledTimes(1);
  });

  it('reads nothing for no tasks', async () => {
    const documents = reads([]);

    expect((await settledAt(documents, parent, [])).size).toBe(0);
    expect(documents.revisionsOfKind).not.toHaveBeenCalled();
  });
});
