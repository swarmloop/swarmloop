import { DataSource } from 'typeorm';
import { repositoryDatabase } from '../repository.spec-helpers';
import { addToQuarter, NO_SPLIT } from './figure-writes';
import { heldDaysOf } from './held-days';
import { noteQuarter } from './quarter-commits';

const DAY = '2026-11-04';
const QUARTER = `${DAY}T10:15:00.000Z`;

async function heldDatabase() {
  const db = await repositoryDatabase();
  const data = db.app.get(DataSource);
  const days = heldDaysOf<string>(data);
  days.hold(0, new Map([[DAY, ['held']]]), days.drops);
  const isHeld = () => days.held(0, [DAY]).missing.length === 0;
  return { db, data, isHeld };
}

describe('noteQuarter', () => {
  it('drops the held day after the outermost commit only, not at a released savepoint', async () => {
    const { db, data, isHeld } = await heldDatabase();
    try {
      let heldInside = false;
      await data.transaction(async (manager) => {
        noteQuarter(manager, QUARTER);
        await manager.transaction(() => Promise.resolve());
        heldInside = isHeld();
      });

      expect(heldInside).toBe(true);
      expect(isHeld()).toBe(false);
    } finally {
      await db.close();
    }
  });

  it('drops the held day at once for a write with no transaction', async () => {
    const { db, data, isHeld } = await heldDatabase();
    try {
      noteQuarter(data.manager, QUARTER);

      expect(isHeld()).toBe(false);
    } finally {
      await db.close();
    }
  });

  it('drops nothing for a transaction that rolls back', async () => {
    const { db, data, isHeld } = await heldDatabase();
    try {
      await expect(
        data.transaction(async (manager) => {
          await addToQuarter(manager, QUARTER, NO_SPLIT, { usd: 1 });
          throw new Error('rolled back');
        }),
      ).rejects.toThrow('rolled back');

      expect(isHeld()).toBe(true);
    } finally {
      await db.close();
    }
  });
});
