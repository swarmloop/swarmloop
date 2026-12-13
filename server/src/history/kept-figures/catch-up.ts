import { Injectable, Logger } from '@nestjs/common';
import type { OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import type { EntityManager } from 'typeorm';
import { recountRuns } from './run-recount';
import { recountTurns } from './turn-recount';
import { holdAttemptCalls, writeVisitSums } from './visit-sums';

/** How many owners one transaction of the start pass counts. */
const BATCH = 500;

/**
 * Counts the rows a build before the kept figures wrote (kept = 0) into their visit, run and planner turn. It is awaited
 * by the module's init, so the figures are counted before any module that imports the history initialises. A batch that
 * fails ends the pass with a warning; the rows stay kept = 0 and the next start counts them.
 */
@Injectable()
export class KeptFiguresCatchUp implements OnModuleInit {
  private readonly logger = new Logger(KeptFiguresCatchUp.name);

  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  async onModuleInit(): Promise<void> {
    try {
      await this.holdVisits();
      await this.countRuns();
      await this.countTurns();
      await this.settleOwnerless();
    } catch (error) {
      this.logger.warn(
        `Figures of rows an older build wrote were not counted and are tried again at the next start: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  private async holdVisits(): Promise<void> {
    await this.inBatches<number>(
      `SELECT id AS owner FROM step_stats WHERE kept = 0 AND id > ? ORDER BY id LIMIT ?`,
      0,
      async (manager, ids) => {
        await holdAttemptCalls(manager, ids);
        await writeVisitSums(manager, ids);
      },
    );
  }

  private async countRuns(): Promise<void> {
    await this.inBatches<number>(
      `SELECT id AS owner FROM runs WHERE id > ? AND (
         key IN (SELECT run_key FROM agent_exchanges WHERE kept = 0)
         OR id IN (SELECT run_id FROM step_stats WHERE kept = 0)
         OR id IN (SELECT run_id FROM loop_events WHERE kept = 0)
       ) ORDER BY id LIMIT ?`,
      0,
      (manager, ids) => recountRuns(manager, ids),
    );
  }

  private async countTurns(): Promise<void> {
    await this.inBatches<string>(
      `SELECT turn_key AS owner FROM backlog_turns WHERE turn_key > ?
         AND turn_key IN (SELECT turn_key FROM agent_exchanges WHERE kept = 0) ORDER BY turn_key LIMIT ?`,
      '',
      (manager, keys) => recountTurns(manager, keys),
    );
  }

  /** Rows whose run or turn is gone have no figure to move; they end kept so no start looks at them again. */
  private async settleOwnerless(): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      for (const table of ['agent_exchanges', 'step_stats', 'loop_events']) {
        await manager.query(`UPDATE ${table} SET kept = 1 WHERE kept = 0`);
      }
    });
  }

  /** Walks the owners the query names after a cursor, one transaction per batch. */
  private async inBatches<T extends number | string>(
    owners: string,
    start: T,
    count: (manager: EntityManager, batch: T[]) => Promise<void>,
  ): Promise<void> {
    let after = start;
    for (;;) {
      const rows: { owner: T }[] = await this.dataSource.query(owners, [after, BATCH]);
      if (rows.length === 0) return;
      const batch = rows.map((row) => row.owner);
      await this.dataSource.transaction((manager) => count(manager, batch));
      after = batch[batch.length - 1];
    }
  }
}
