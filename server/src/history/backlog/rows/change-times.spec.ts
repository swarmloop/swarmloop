import { DataSource } from 'typeorm';
import { repositoryDatabase } from '../../repository.spec-helpers';
import { BacklogEntity } from '../backlog.entities';
import { noteMessage, touchBacklog } from './change-times';

async function withBacklog(body: (data: DataSource, id: number) => Promise<void>) {
  const db = await repositoryDatabase();
  try {
    const data = db.app.get(DataSource);
    const row = await data.manager.save(BacklogEntity, {
      name: 'crm',
      owner: 'ada',
      repositories: '[]',
      mergeMode: 'green',
      paused: false,
      createdAt: '2026-11-01T00:00:00.000Z',
      changedAt: '2026-11-01T00:00:00.000Z',
      lastMessageAt: null,
    });
    await body(data, row.id);
  } finally {
    await db.close();
  }
}

const times = async (data: DataSource, id: number) => {
  const row = await data.manager.findOneByOrFail(BacklogEntity, { id });
  return { changedAt: row.changedAt, lastMessageAt: row.lastMessageAt };
};

describe('change times', () => {
  it('moves changedAt to a later time and not to an earlier one', () =>
    withBacklog(async (data, id) => {
      await touchBacklog(data.manager, id, '2026-11-03T00:00:00.000Z');
      await touchBacklog(data.manager, id, '2026-11-02T00:00:00.000Z');
      expect(await times(data, id)).toEqual({ changedAt: '2026-11-03T00:00:00.000Z', lastMessageAt: null });
    }));

  it('sets lastMessageAt to a later message time and leaves changedAt', () =>
    withBacklog(async (data, id) => {
      await noteMessage(data.manager, id, '2026-11-05T00:00:00.000Z');
      await noteMessage(data.manager, id, '2026-11-04T00:00:00.000Z');
      expect(await times(data, id)).toEqual({
        changedAt: '2026-11-01T00:00:00.000Z',
        lastMessageAt: '2026-11-05T00:00:00.000Z',
      });
    }));

  it('changes nothing for a run with no backlog', () =>
    withBacklog(async (data, id) => {
      await touchBacklog(data.manager, null, '2026-11-09T00:00:00.000Z');
      await touchBacklog(data.manager, undefined, '2026-11-09T00:00:00.000Z');
      expect((await times(data, id)).changedAt).toBe('2026-11-01T00:00:00.000Z');
    }));
});
