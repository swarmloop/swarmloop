import { Injectable, Logger } from '@nestjs/common';
import type { OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import type { EntityManager } from 'typeorm';
import { rows } from '../../database/raw-query';
import { finishedSql } from '../../stats/finished';
import { recountRuns } from './run-recount';
import { recountTurns } from './turn-recount';
import { holdAttemptCalls, writeVisitSums } from '../visit-sums';

/** How many rows one transaction of the pass counts. */
const BATCH = 200;

/**
 * Counts into their owners the rows an older build wrote (call, step and loop rows with kept = 0), through the
 * one recount rule of this folder. Nest awaits it, so every module that imports HistoryModule counts at its own
 * init only after the figures are kept. A batch is one transaction; a failure is logged and the next start goes on.
 * Each kind is paged by id from the last one seen, so a row that cannot reach kept = 1 cannot repeat the pass.
 */
@Injectable()
export class KeptFiguresCatchUp implements OnModuleInit {
  private readonly logger = new Logger(KeptFiguresCatchUp.name);

  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  async onModuleInit(): Promise<void> {
    try {
      await this.pages<number>(
        `SELECT s.id AS id FROM step_stats s WHERE s.kept = 0 AND ${finishedSql('s')} AND s.id > :after AND EXISTS (SELECT 1 FROM runs r WHERE r.id = s.run_id)
         ORDER BY s.id LIMIT :limit`,
        async (manager, ids) => {
          await holdAttemptCalls(manager, ids);
          await writeVisitSums(manager, ids);
        },
        0,
      );
      await this.pages<number>(
        `SELECT r.id AS id FROM runs r WHERE r.id > :after AND (
           EXISTS (SELECT 1 FROM agent_exchanges e WHERE e.run_key = r.key AND e.kept = 0)
           OR EXISTS (SELECT 1 FROM step_stats s WHERE s.run_id = r.id AND s.kept = 0 AND ${finishedSql('s')})
           OR EXISTS (SELECT 1 FROM loop_events l WHERE l.run_id = r.id AND l.kept = 0)
         ) ORDER BY r.id LIMIT :limit`,
        recountRuns,
        0,
      );
      await this.pages<string>(
        `SELECT t.turn_key AS id FROM backlog_turns t WHERE t.turn_key > :after AND
           EXISTS (SELECT 1 FROM agent_exchanges e WHERE e.turn_key = t.turn_key AND e.kept = 0)
         ORDER BY t.turn_key LIMIT :limit`,
        recountTurns,
        '',
      );
    } catch (error) {
      this.logger.warn(
        `Counting the figures of older rows stopped, the next start goes on: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private async pages<Id extends number | string>(
    select: string,
    count: (manager: EntityManager, ids: Id[]) => Promise<void>,
    first: Id,
  ): Promise<void> {
    let after = first;
    for (;;) {
      const page = await rows<{ id: Id }>(this.dataSource, select, { after, limit: BATCH });
      if (page.length === 0) return;
      const ids = page.map((row) => row.id);
      await this.dataSource.transaction((manager) => count(manager, ids));
      if (page.length < BATCH) return;
      after = ids[ids.length - 1];
    }
  }
}
