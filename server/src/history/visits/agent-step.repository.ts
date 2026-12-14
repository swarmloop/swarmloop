import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Clock } from '../../core/clock';
import { transaction } from '../database/transaction';
import { AgentStepEntity } from './agent-step.entity';

/** The agent session a chat keeps between launches. */
export interface StoredSession {
  chatId: string;
  runtime: string;
  model: string;
  resumed: boolean;
  completed: boolean;
  killReason: string | null;
  usd: number | null;
  resultName: string | null;
}

/** The launch count of a step and the agent session of its chat, one row per owner key and step. */
@Injectable()
export class AgentStepRepository {
  constructor(
    @InjectRepository(AgentStepEntity) private readonly rows: Repository<AgentStepEntity>,
    private readonly clock: Clock,
  ) {}

  /** Counts one launch of `step` of the run `key`, in one atomic statement. */
  async countLaunch(key: string, step: string): Promise<void> {
    await transaction(this.rows.manager.connection, (manager) =>
      manager.query(
        `INSERT INTO agent_steps (owner_key, step, launches, updated_at) VALUES (?, ?, 1, ?)
         ON CONFLICT (owner_key, step) DO UPDATE SET launches = launches + 1, updated_at = excluded.updated_at`,
        [key, step, this.clock.iso()],
      ),
    );
  }

  /** Sets the launch count of `step` of the run `key` to `count`, unless the row already counts more. */
  async setLaunches(key: string, step: string, count: number): Promise<void> {
    await transaction(this.rows.manager.connection, (manager) =>
      manager.query(
        `INSERT INTO agent_steps (owner_key, step, launches, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (owner_key, step) DO UPDATE SET launches = MAX(launches, excluded.launches), updated_at = excluded.updated_at`,
        [key, step, count, this.clock.iso()],
      ),
    );
  }

  /** How many launches `step` of the run `key` has had. */
  async launches(key: string, step: string): Promise<number> {
    return (await this.rows.findOneBy({ ownerKey: key, step }))?.launches ?? 0;
  }

  /** The session of a chat and session home, or null when none is stored. */
  async session(chatKey: string, home: string): Promise<StoredSession | null> {
    const row = await this.rows.findOneBy({ ownerKey: chatKey, step: home });
    if (!row || row.chatId === null) {
      return null;
    }
    return {
      chatId: row.chatId,
      runtime: row.runtime ?? '',
      model: row.model ?? '',
      resumed: row.resumed ?? false,
      completed: row.completed ?? false,
      killReason: row.killReason,
      usd: row.usd,
      resultName: row.resultName,
    };
  }

  /** Stores the session; the launch count of the row stays. */
  async saveSession(chatKey: string, home: string, state: StoredSession): Promise<void> {
    await transaction(this.rows.manager.connection, (manager) =>
      manager.query(
        `INSERT INTO agent_steps (owner_key, step, chat_id, runtime, model, resumed, completed, kill_reason, usd, result_name, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (owner_key, step) DO UPDATE SET chat_id = excluded.chat_id, runtime = excluded.runtime,
           model = excluded.model, resumed = excluded.resumed, completed = excluded.completed,
           kill_reason = excluded.kill_reason, usd = excluded.usd, result_name = excluded.result_name,
           updated_at = excluded.updated_at`,
        [
          chatKey,
          home,
          state.chatId,
          state.runtime,
          state.model,
          state.resumed ? 1 : 0,
          state.completed ? 1 : 0,
          state.killReason,
          state.usd,
          state.resultName,
          this.clock.iso(),
        ],
      ),
    );
  }

  /** Clears the session; the launch count of the row stays. */
  async dropSession(chatKey: string, home: string): Promise<void> {
    await transaction(this.rows.manager.connection, (manager) =>
      manager.update(
        AgentStepEntity,
        { ownerKey: chatKey, step: home },
        {
          chatId: null,
          runtime: null,
          model: null,
          resumed: null,
          completed: null,
          killReason: null,
          usd: null,
          resultName: null,
          updatedAt: this.clock.iso(),
        },
      ),
    );
  }
}
