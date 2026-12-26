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

/** The last `KEPT_VISITS` entries of a jsonb array, newest last. */
function lastKept(array: string): string {
  return `(SELECT COALESCE(jsonb_agg(value ORDER BY ord), '[]'::jsonb)
     FROM jsonb_array_elements(${array}) WITH ORDINALITY AS kept(value, ord)
     WHERE ord > jsonb_array_length(${array}) - ${KEPT_VISITS})`;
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
   * the visit end: one upsert of all the keys by the unique index. The append happens inside the statement under the
   * row lock, so a second write of the same key waits for the first to commit and appends to its row. The held rows of
   * the keys are dropped once the transaction commits.
   */
  async write(manager: EntityManager, peaks: readonly WorkPeak[]): Promise<void> {
    if (peaks.length === 0) return;
    const keys = peaks.map(({ key }) => key);
    await write(
      manager,
      `WITH written AS (
         SELECT repository, kind, name, jsonb_agg(peak ORDER BY ord) AS peaks, jsonb_agg(cpu ORDER BY ord) AS cpus
         FROM unnest(:repositories::varchar[], :kinds::varchar[], :names::varchar[], :peaks::float8[], :cpus::float8[])
           WITH ORDINALITY AS given(repository, kind, name, peak, cpu, ord)
         GROUP BY repository, kind, name)
       INSERT INTO kept_needs (repository, kind, name, peaks, cpus, updated_at)
       SELECT repository, kind, name, ${lastKept('written.peaks')}, ${lastKept('written.cpus')}, :at::varchar
       FROM written
       ON CONFLICT (repository, kind, name) DO UPDATE SET
         peaks = ${lastKept('kept_needs.peaks || excluded.peaks')},
         cpus = ${lastKept('kept_needs.cpus || excluded.cpus')},
         updated_at = excluded.updated_at`,
      {
        ...columnsOf(keys),
        peaks: peaks.map(({ memPeak }) => memPeak),
        cpus: peaks.map(({ cpuAvg }) => cpuAvg),
        at: this.clock.iso(),
      },
    );
    noteKeptWrite(manager, uniqueKeys(keys).map(workKeyId));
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
