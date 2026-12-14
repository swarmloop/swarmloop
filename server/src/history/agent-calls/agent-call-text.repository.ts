import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';
import { placeholders } from '../database/sql-placeholders';

/** The prompt and answer of one call. */
export interface CallTexts {
  request: string;
  response: string;
}

/** The one reader of `agent_exchange_texts`. The log's writer (`AgentCallRepository`) writes it; no sum or count over calls reads it. */
@Injectable()
export class AgentCallTextRepository {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  /** Which of these calls have a prompt or an answer stored. Only the ids are read, never the texts. */
  async withText(ids: number[]): Promise<Set<number>> {
    if (ids.length === 0) {
      return new Set();
    }
    const rows: { id: number }[] = await this.dataSource.query(
      `SELECT id FROM agent_exchange_texts WHERE id IN (${placeholders(ids)})`,
      ids,
    );
    return new Set(rows.map((row) => row.id));
  }

  /** The texts of these calls; a call with none is absent. */
  async textsOf(ids: number[]): Promise<Map<number, CallTexts>> {
    if (ids.length === 0) {
      return new Map();
    }
    const rows: { id: number; request: string; response: string }[] = await this.dataSource.query(
      `SELECT id, request_text AS request, response_text AS response FROM agent_exchange_texts
       WHERE id IN (${placeholders(ids)})`,
      ids,
    );
    return new Map(rows.map((row) => [row.id, { request: row.request, response: row.response }]));
  }

  /** Removes the texts of every call of these stored visits, through `manager` when the caller is inside a transaction. */
  async removeOfStats(statIds: number[], manager?: EntityManager): Promise<void> {
    if (statIds.length === 0) {
      return;
    }
    await (manager ?? this.dataSource).query(
      `DELETE FROM agent_exchange_texts
       WHERE id IN (SELECT id FROM agent_exchanges WHERE step_stat_id IN (${placeholders(statIds)}))`,
      statIds,
    );
  }
}
