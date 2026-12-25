import type { RunEntity } from '../../../history/entities';
import { HopRun } from './hop-run';

describe('HopRun', () => {
  const countingRuns = () => {
    const reads = { count: 0 };
    const findRun = async (key: string) => ({ key, read: (reads.count += 1) }) as unknown as RunEntity;
    return { reads, findRun };
  };

  it('gives every caller of one hop the one row it read first', async () => {
    const { reads, findRun } = countingRuns();
    const hop = new HopRun({ findRun }, 'PROJ-1');

    const first = await hop.row();
    const second = await hop.row();

    expect(second).toBe(first);
    expect(reads.count).toBe(1);
  });

  it('reads the row again in one query on fresh() and shares that row with later callers', async () => {
    const { reads, findRun } = countingRuns();
    const hop = new HopRun({ findRun }, 'PROJ-1');
    const first = await hop.row();

    const fresh = await hop.fresh();
    const later = await hop.row();

    expect(fresh).not.toBe(first);
    expect(later).toBe(fresh);
    expect(reads.count).toBe(2);
  });

  it('keeps a run that is not stored as the one answer of its hop', async () => {
    const reads = { count: 0 };
    const findRun = async () => {
      reads.count += 1;
      return null;
    };
    const hop = new HopRun({ findRun }, 'GONE-1');

    await expect(hop.row()).resolves.toBeNull();
    await expect(hop.row()).resolves.toBeNull();
    expect(reads.count).toBe(1);
  });
});
