import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { MoreThanOrEqual, Repository } from 'typeorm';
import { write } from '../database/raw-query';
import { ServerStallEntity, SlowRequestEntity } from './server-stall.entities';

export type ServerStallDraft = Omit<ServerStallEntity, 'id'>;

/** The server's stalls. Records are only added. */
@Injectable()
export class ServerStallRepository {
  constructor(@InjectRepository(ServerStallEntity) private readonly rows: Repository<ServerStallEntity>) {}

  async record(draft: ServerStallDraft): Promise<void> {
    await this.rows.insert(draft);
  }

  /** The stalls that started at or after `iso`, oldest first. */
  since(iso: string): Promise<ServerStallEntity[]> {
    return this.rows.find({ where: { startedAt: MoreThanOrEqual(iso) }, order: { startedAt: 'ASC', id: 'ASC' } });
  }
}

/** Slow requests counted per route. */
@Injectable()
export class SlowRequestRepository {
  constructor(@InjectRepository(SlowRequestEntity) private readonly rows: Repository<SlowRequestEntity>) {}

  async add(route: string, ms: number, at: string): Promise<void> {
    await write(
      this.rows.manager,
      `INSERT INTO "slow_requests" ("route", "count", "total_ms", "longest_ms", "last_at")
       VALUES (:route, 1, CAST(:ms AS bigint), CAST(:ms AS bigint), :at)
       ON CONFLICT("route") DO UPDATE SET "count" = "slow_requests"."count" + 1,
       "total_ms" = "slow_requests"."total_ms" + excluded."total_ms",
       "longest_ms" = CASE WHEN excluded."longest_ms" > "slow_requests"."longest_ms"
         THEN excluded."longest_ms" ELSE "slow_requests"."longest_ms" END,
       "last_at" = excluded."last_at"`,
      { route, ms, at },
    );
  }
}
