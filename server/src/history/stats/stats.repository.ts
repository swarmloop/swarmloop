import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { MoreThanOrEqual, Repository } from 'typeorm';
import { latestDocumentsOf } from '../documents/latest-document';
import { DocumentEntity } from '../entities';
import { ServerStallEntity } from '../waits/server-stall.entities';

export type StatsStallRow = Pick<ServerStallEntity, 'startedAt' | 'durationMs' | 'kind'>;

/** What the statistics read besides the kept figures: the server stalls and the requirements a run is titled by. */
@Injectable()
export class StatsRepository {
  constructor(
    @InjectRepository(ServerStallEntity) private readonly stalls: Repository<ServerStallEntity>,
    @InjectRepository(DocumentEntity) private readonly documents: Repository<DocumentEntity>,
  ) {}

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
