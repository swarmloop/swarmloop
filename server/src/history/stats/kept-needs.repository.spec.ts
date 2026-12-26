import { DataSource } from 'typeorm';
import { measureStatements } from '../../testing/query-count.spec-helpers';
import { repositoryDatabase } from '../repository.spec-helpers';
import { KeptNeedsRepository } from './kept-needs.repository';
import type { WorkKey, WorkPeak } from './kept-needs';

const GB = 1024 ** 3;
const IMPLEMENT: WorkKey = { repository: 'web', kind: 'agent', name: 'implement' };
const CHECK: WorkKey = { repository: 'web', kind: 'check', name: 'lint' };
const SERVICE: WorkKey = { repository: 'web', kind: 'service', name: 'postgres' };

const peak = (key: WorkKey, memPeak: number, cpuAvg = 50): WorkPeak => ({ key, memPeak, cpuAvg });

async function database() {
  const db = await repositoryDatabase();
  const data = db.app.get(DataSource);
  const needs = db.app.get(KeptNeedsRepository);
  const store = (...peaks: WorkPeak[]) => data.transaction((manager) => needs.write(manager, peaks));
  return { db, data, needs, store };
}

describe('KeptNeedsRepository', () => {
  it('loads keys it does not hold in one statement of kept_needs alone, and nothing for keys it holds', async () => {
    const { db, data, needs } = await database();
    try {
      const keys = [IMPLEMENT, CHECK, SERVICE];

      const first = await measureStatements(data, () => needs.load(keys));
      const again = await measureStatements(data, () => needs.load([...keys, CHECK]));

      expect(first.counted).toHaveLength(1);
      expect(first.counted[0].text).toContain('kept_needs');
      expect(first.counted[0].text).not.toContain('resource_samples');
      expect(again.counted).toHaveLength(0);
    } finally {
      await db.close();
    }
  });

  it('answers a need from memory with the value 9 of 10 stored peaks stay under, and the starting value of a key with no row', async () => {
    const { db, data, needs, store } = await database();
    try {
      for (let at = 1; at <= 10; at += 1) await store(peak(IMPLEMENT, at * 100, at * 10));
      await needs.load([IMPLEMENT, CHECK]);

      const answer = await measureStatements(data, async () => [needs.need(IMPLEMENT, true), needs.need(CHECK, false)]);
      const [implement, check] = answer.result;
      const reload = await measureStatements(data, () => needs.load([CHECK]));

      expect(answer.counted).toHaveLength(0);
      expect(implement.memoryBytes).toBe(900);
      expect(implement.cpus).toBeCloseTo(0.55);
      expect(check).toEqual({ memoryBytes: 2 * GB, cpus: 1 });
      expect(reload.counted).toHaveLength(0);
    } finally {
      await db.close();
    }
  });

  it('gives the starting value of a key that was never loaded and sends no query', async () => {
    const { db, data, needs } = await database();
    try {
      const answer = await measureStatements(data, async () => needs.need(IMPLEMENT, true));

      expect(answer.result.memoryBytes).toBe(3 * GB);
      expect(answer.counted).toHaveLength(0);
    } finally {
      await db.close();
    }
  });

  it('writes the peaks of two keys in two statements of kept_needs inside one transaction', async () => {
    const { db, data, store } = await database();
    try {
      const { counted } = await measureStatements(data, () => store(peak(IMPLEMENT, 500), peak(SERVICE, 700)));

      const named = counted.filter(({ text }) => text.includes('kept_needs'));
      expect(named).toHaveLength(2);
      expect(counted.every(({ text }) => !text.includes('resource_samples'))).toBe(true);
    } finally {
      await db.close();
    }
  });

  it('appends two peaks of one key in order and keeps only the last 20', async () => {
    const { db, data, store } = await database();
    try {
      for (let at = 1; at <= 21; at += 1) await store(peak(IMPLEMENT, at, at));
      await store(peak(CHECK, 1, 1), peak(CHECK, 2, 2));

      const stored = await data.query<{ name: string; peaks: number[]; cpus: number[] }[]>(
        'SELECT name, peaks, cpus FROM kept_needs ORDER BY name',
      );

      expect(stored).toEqual([
        {
          name: 'implement',
          peaks: Array.from({ length: 20 }, (_, at) => at + 2),
          cpus: Array.from({ length: 20 }, (_, at) => at + 2),
        },
        { name: 'lint', peaks: [1, 2], cpus: [1, 2] },
      ]);
    } finally {
      await db.close();
    }
  });

  it('reads a key again after a committed write and shows the new peak', async () => {
    const { db, data, needs, store } = await database();
    try {
      await needs.load([IMPLEMENT]);
      expect(needs.need(IMPLEMENT, true).memoryBytes).toBe(3 * GB);

      await store(peak(IMPLEMENT, 1234));
      const reload = await measureStatements(data, () => needs.load([IMPLEMENT]));

      expect(reload.counted).toHaveLength(1);
      expect(needs.need(IMPLEMENT, true).memoryBytes).toBe(1234);
    } finally {
      await db.close();
    }
  });

  it('keeps the old value and reads nothing again when the transaction that wrote rolls back', async () => {
    const { db, data, needs, store } = await database();
    try {
      await store(peak(IMPLEMENT, 1000));
      await needs.load([IMPLEMENT]);

      await expect(
        data.transaction(async (manager) => {
          await needs.write(manager, [peak(IMPLEMENT, 9000)]);
          throw new Error('rolled back');
        }),
      ).rejects.toThrow('rolled back');
      const reload = await measureStatements(data, () => needs.load([IMPLEMENT]));

      expect(needs.need(IMPLEMENT, true).memoryBytes).toBe(1000);
      expect(reload.counted).toHaveLength(0);
    } finally {
      await db.close();
    }
  });
});
