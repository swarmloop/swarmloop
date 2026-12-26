import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import type { EntityManager } from 'typeorm';
import { Clock } from '../../core/clock';
import { rows, write } from '../database/raw-query';
import { heldNeedsOf, noteKeptWrite } from './held-needs';
import type { KeptRow } from './held-needs';
import { KEPT_VISITS, keptNeed, workKeyId } from './kept-needs';
import type { KeptNeed, WorkKey, WorkPeak } from './kept-needs';

interface StoredRow {
  repository: string;
  kind: WorkKey['kind'];
  name: string;
  peaks: number[];
  cpus: number[];
}

/** The keys that differ by `workKeyId`, each once, in the order given. */
function uniqueKeys(keys: readonly WorkKey[]): WorkKey[] {
  return [...new Map(keys.map((key) => [workKeyId(key), key])).values()];
}

/** The columns of a list of keys, as the lists the statements unnest. */
function columnsOf(keys: readonly WorkKey[]): { repositories: string[]; kinds: string[]; names: string[] } {
  return {
    repositories: keys.map((key) => key.repository),
    kinds: keys.map((key) => key.kind),
    names: keys.map((key) => key.name),
  };
}

/**
 * What each kind of work needed in its last visits, one row for each repository, kind and name. A start loads the keys it
 * does not hold and then asks `need`, which sends no query; a visit end writes its peaks inside its transaction.
 */
@Injectable()
export class KeptNeedsRepository {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly clock: Clock,
  ) {}

  /** Reads the keys this server does not hold yet in one statement by the unique index, and none when it holds them all. */
  async load(keys: readonly WorkKey[]): Promise<void> {
    const held = heldNeedsOf(this.dataSource);
    const missing = uniqueKeys(keys).filter((key) => !held.held(workKeyId(key)));
    if (missing.length === 0) return;
    const dropsAtStart = held.drops;
    const found = await this.read(this.dataSource, missing);
    const entries = new Map<string, KeptRow>(
      missing.map((key) => [workKeyId(key), found.get(workKeyId(key)) ?? { peaks: [], cpus: [] }]),
    );
    held.hold(entries, dropsAtStart);
  }

  /** The need of a kind of work from the rows held, or its starting value; sends no query. */
  need(key: WorkKey, writes: boolean): KeptNeed {
    const held = heldNeedsOf(this.dataSource).held(workKeyId(key));
    return keptNeed(held?.peaks ?? [], held?.cpus, key, writes);
  }

  /**
   * Adds the peaks of a visit to the rows of their keys, keeping the last `KEPT_VISITS` of each, in the transaction of
   * the visit end: one read of the keys by the unique index and one upsert of all of them. The held rows of the keys
   * are dropped once the transaction commits.
   */
  async write(manager: EntityManager, peaks: readonly WorkPeak[]): Promise<void> {
    if (peaks.length === 0) return;
    const stored = await this.read(manager, uniqueKeys(peaks.map(({ key }) => key)));
    const next = new Map<string, { key: WorkKey; row: KeptRow }>();
    for (const { key, memPeak, cpuAvg } of peaks) {
      const id = workKeyId(key);
      const before = next.get(id)?.row ?? stored.get(id) ?? { peaks: [], cpus: [] };
      next.set(id, {
        key,
        row: {
          peaks: [...before.peaks, memPeak].slice(-KEPT_VISITS),
          cpus: [...before.cpus, cpuAvg].slice(-KEPT_VISITS),
        },
      });
    }
    const entries = [...next.values()];
    await write(
      manager,
      `INSERT INTO kept_needs (repository, kind, name, peaks, cpus, updated_at)
       SELECT repository, kind, name, peaks::jsonb, cpus::jsonb, :at::varchar
       FROM unnest(:repositories::varchar[], :kinds::varchar[], :names::varchar[], :peaks::text[], :cpus::text[])
         AS written(repository, kind, name, peaks, cpus)
       ON CONFLICT (repository, kind, name) DO UPDATE SET
         peaks = excluded.peaks, cpus = excluded.cpus, updated_at = excluded.updated_at`,
      {
        ...columnsOf(entries.map(({ key }) => key)),
        peaks: entries.map(({ row }) => JSON.stringify(row.peaks)),
        cpus: entries.map(({ row }) => JSON.stringify(row.cpus)),
        at: this.clock.iso(),
      },
    );
    noteKeptWrite(manager, [...next.keys()]);
  }

  /** The stored rows of the keys, by `workKeyId`, in one statement that the unique index serves. */
  private async read(target: EntityManager | DataSource, keys: readonly WorkKey[]): Promise<Map<string, KeptRow>> {
    const found = await rows<StoredRow>(
      target,
      `SELECT kept.repository, kept.kind, kept.name, kept.peaks, kept.cpus
       FROM unnest(:repositories::varchar[], :kinds::varchar[], :names::varchar[]) AS asked(repository, kind, name)
       JOIN kept_needs kept ON kept.repository = asked.repository AND kept.kind = asked.kind AND kept.name = asked.name`,
      columnsOf(keys),
    );
    return new Map(found.map((row) => [workKeyId(row), { peaks: row.peaks, cpus: row.cpus }]));
  }
}
