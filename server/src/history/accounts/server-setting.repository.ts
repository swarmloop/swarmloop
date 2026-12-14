import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { transaction } from '../database/transaction';
import { ServerSettingEntity } from './server-setting.entity';

/** The settings of the server as a whole, one JSON value per key. */
@Injectable()
export class ServerSettingRepository {
  constructor(@InjectRepository(ServerSettingEntity) private readonly rows: Repository<ServerSettingEntity>) {}

  /** The stored value, or null when the key has no row. */
  async get(key: string): Promise<unknown> {
    const row = await this.rows.findOneBy({ key });
    return row ? (JSON.parse(row.value) as unknown) : null;
  }

  /** Stores the value, replacing an earlier one. */
  async set(key: string, value: unknown): Promise<void> {
    await transaction(this.rows.manager.connection, (manager) =>
      manager.upsert(ServerSettingEntity, { key, value: JSON.stringify(value) }, ['key']),
    );
  }

  async delete(key: string): Promise<void> {
    await transaction(this.rows.manager.connection, (manager) => manager.delete(ServerSettingEntity, { key }));
  }
}
