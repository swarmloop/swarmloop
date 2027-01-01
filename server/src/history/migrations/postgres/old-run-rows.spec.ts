import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { migratedDatabase } from '../../../testing/postgres-database.spec-helpers';
import { allRows } from './step-statuses.spec-helpers';
import { migrateOldRows, openWord, seedAhead, seedCutReviewers, seedRebased } from './old-run-rows.spec-helpers';

async function inDatabase(check: (data: DataSource) => Promise<void>): Promise<void> {
  const own = await migratedDatabase();
  const data = await new DataSource({ ...own.options }).initialize();
  try {
    await check(data);
  } finally {
    await data.destroy();
    await own.close();
  }
}

describe('OldRunRows1804100000000', () => {
  it('reads a reviewer that launched and stored nothing as failed, and no other reviewer', () =>
    inDatabase(async (data) => {
      const { cut, earlier } = await seedCutReviewers(data);
      await migrateOldRows(data);
      expect(await openWord(data, cut, 'code-review-code')).toBe('failed');
      expect(await openWord(data, cut, 'code-review-behavior')).toBeNull();
      expect(await openWord(data, cut, 'code-review-requirements')).toBeNull();
      expect(await openWord(data, cut, 'code-review-quality')).toBeNull();
      expect(await openWord(data, earlier, 'code-review-code')).toBeNull();
    }));

  it('marks the steps of an open rebase that have not run since again, and the reviewers of a code review with them', () =>
    inDatabase(async (data) => {
      const { checks, review, done } = await seedRebased(data);
      await migrateOldRows(data);
      expect(await openWord(data, checks, 'checks')).toBeNull();
      expect(await openWord(data, checks, 'commit')).toBe('again');
      expect(await openWord(data, checks, 'pipeline')).toBe('again');
      expect(await openWord(data, checks, 'merge-request')).toBeNull();
      expect(await openWord(data, review, 'code-review')).toBe('again');
      expect(await openWord(data, review, 'code-review-code')).toBe('again');
      expect(await openWord(data, review, 'code-review-requirements')).toBe('again');
      expect(await openWord(data, review, 'code-review-behavior')).toBeNull();
      expect(await openWord(data, done, 'commit')).toBeNull();
    }));

  it('reads done for a step ahead of the current one that ended otherwise, apart from a loop step that waited and code review', () =>
    inDatabase(async (data) => {
      const run = await seedAhead(data);
      await migrateOldRows(data);
      expect(await openWord(data, run, 'checks')).toBe('done');
      expect(await openWord(data, run, 'commit')).toBe('done');
      expect(await openWord(data, run, 'pipeline')).toBeNull();
      expect(await openWord(data, run, 'merge-request')).toBeNull();
      expect(await openWord(data, run, 'code-review')).toBeNull();
      expect(await openWord(data, run, 'plan')).toBeNull();
    }));

  it('adds rows only: run twice it gives the same rows, and no finished row changes', () =>
    inDatabase(async (data) => {
      await seedCutReviewers(data);
      await seedRebased(data);
      await seedAhead(data);
      const before = await allRows(data);
      await migrateOldRows(data);
      const once = await allRows(data);
      await migrateOldRows(data);
      expect(await allRows(data)).toEqual(once);
      expect(once.filter((row) => row.finished_at !== null)).toEqual(before.filter((row) => row.finished_at !== null));
      expect(once.length).toBeGreaterThan(before.length);
    }));
});
