import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { MoreThanOrEqual, Repository } from 'typeorm';
import { latestDocumentsOf } from '../documents/latest-document';
import { DocumentEntity, RunEntity } from '../entities';
import { ServerStallEntity } from '../waits/server-stall.entities';
import { rows } from '../database/raw-query';
import { parseMedians, rangeMediansSql, type MedianRow, type StatsMedians } from './range-medians';
import type { RunNameRow } from './range-runs';
import { PROMPT_FOR_TITLE, TITLE_MARK_CHARACTERS } from '../documents/title-marks';

export type StatsStallRow = Pick<ServerStallEntity, 'startedAt' | 'durationMs' | 'kind'>;

/**
 * What the statistics read besides the kept figures: the names of the runs, the server stalls, the requirements a run is
 * titled by and the medians of the runs of the range, which the database works out in one statement.
 */
@Injectable()
export class StatsRepository {
  constructor(
    @InjectRepository(RunEntity) private readonly runs: Repository<RunEntity>,
    @InjectRepository(ServerStallEntity) private readonly stalls: Repository<ServerStallEntity>,
    @InjectRepository(DocumentEntity) private readonly documents: Repository<DocumentEntity>,
  ) {}

  /** The prompt and the agent of each run created at `since` or later (every run when null), in one statement. */
  runNames(since: string | null): Promise<RunNameRow[]> {
    return rows<RunNameRow>(
      this.runs.manager,
      `SELECT run.id AS id, ${PROMPT_FOR_TITLE} AS prompt, run.runtime AS runtime FROM runs run
       ${since === null ? '' : 'WHERE run.created_at >= :since'} ORDER BY run.id`,
      { marks: TITLE_MARK_CHARACTERS, since },
    );
  }

  /** Every median of the runs created at `since` or later (every run when null) for a viewer `tzOffset` minutes behind UTC, in one statement. */
  async mediansOf(since: string | null, tzOffset: number): Promise<StatsMedians> {
    return parseMedians(await rows<MedianRow>(this.runs.manager, rangeMediansSql(since !== null), { since, tzOffset }));
  }

  /** The server stalls that began at `since` or later (every stall when null), oldest first. */
  stallsSince(since: string | null): Promise<StatsStallRow[]> {
    return this.stalls.find({
      select: { startedAt: true, durationMs: true, kind: true },
      where: since === null ? {} : { startedAt: MoreThanOrEqual(since) },
      order: { id: 'ASC' },
    });
  }

  /** The latest requirements document of each of these runs, by run id. */
  async requirementsOf(runIds: number[]): Promise<Map<number, string>> {
    const found = await latestDocumentsOf(this.documents, runIds, ['requirements']);
    return new Map(found.map(({ runId, body }) => [runId, body]));
  }
}
