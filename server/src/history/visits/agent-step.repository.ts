import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Clock } from '../../core/clock';
import { write } from '../database/raw-query';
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
      write(
        manager,
        `INSERT INTO agent_steps (owner_key, step, launches, updated_at) VALUES (:key, :step, 1, :at)
         ON CONFLICT (owner_key, step) DO UPDATE SET launches = agent_steps.launches + 1, updated_at = excluded.updated_at`,
        { key, step, at: this.clock.iso() },
      ),
    );
  }

  /** Sets the launch count of `step` of the run `key` to `count`, unless the row already counts more. */
  async setLaunches(key: string, step: string, count: number): Promise<void> {
    await transaction(this.rows.manager.connection, (manager) =>
      write(
        manager,
        `INSERT INTO agent_steps (owner_key, step, launches, updated_at) VALUES (:key, :step, :count, :at)
         ON CONFLICT (owner_key, step) DO UPDATE SET
           launches = CASE WHEN agent_steps.launches > excluded.launches THEN agent_steps.launches ELSE excluded.launches END,
           updated_at = excluded.updated_at`,
        { key, step, count, at: this.clock.iso() },
      ),
    );
  }

  /** How many launches each step of the run `key` has had, in one statement; a step with no row is absent. */
  async launchesOf(key: string): Promise<Map<string, number>> {
    const found = await this.rows.find({ where: { ownerKey: key }, select: { step: true, launches: true } });
    return new Map(found.map(({ step, launches }) => [step, launches]));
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
      resultName: row.resultName,
    };
  }

  /** Stores the session; the launch count of the row stays. */
  async saveSession(chatKey: string, home: string, state: StoredSession): Promise<void> {
    await transaction(this.rows.manager.connection, (manager) =>
      write(
        manager,
        `INSERT INTO agent_steps (owner_key, step, chat_id, runtime, model, resumed, completed, kill_reason, result_name, updated_at)
         VALUES (:chatKey, :home, :chatId, :runtime, :model, :resumed, :completed, :killReason, :resultName, :at)
         ON CONFLICT (owner_key, step) DO UPDATE SET chat_id = excluded.chat_id, runtime = excluded.runtime,
           model = excluded.model, resumed = excluded.resumed, completed = excluded.completed,
           kill_reason = excluded.kill_reason, result_name = excluded.result_name,
           updated_at = excluded.updated_at`,
        {
          chatKey,
          home,
          chatId: state.chatId,
          runtime: state.runtime,
          model: state.model,
          resumed: state.resumed ? 1 : 0,
          completed: state.completed ? 1 : 0,
          killReason: state.killReason,
          resultName: state.resultName,
          at: this.clock.iso(),
        },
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
          resultName: null,
          updatedAt: this.clock.iso(),
        },
      ),
    );
  }
}
