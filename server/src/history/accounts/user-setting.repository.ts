import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import type { SettingsBody } from '../../contract/api';
import { UserSettingEntity } from './connection-entities';
import { transaction } from '../database/transaction';

/** The keys of `SettingsBody`; a stored row with another key (an old personal `split`) is ignored. */
const KNOWN_KEYS = ['agents', 'paysPastLimit', 'language'];

/** The settings a person chose for their own runs. One row per setting key; a key without a row is the server default. */
@Injectable()
export class UserSettingRepository {
  constructor(@InjectRepository(UserSettingEntity) private readonly rows: Repository<UserSettingEntity>) {}

  /** The person's stored settings, or null when they have none. */
  async read(login: string): Promise<SettingsBody | null> {
    return (await this.readMany([login])).get(login) ?? null;
  }

  /** The stored settings of many people in one statement. A person with none is absent from the map. */
  async readMany(logins: readonly string[]): Promise<Map<string, SettingsBody>> {
    const settings = new Map<string, SettingsBody>();
    if (logins.length === 0) {
      return settings;
    }
    const bodies = new Map<string, Record<string, unknown>>();
    const stored = (await this.rows.findBy({ login: In([...logins]) })).filter((row) => KNOWN_KEYS.includes(row.key));
    for (const row of stored) {
      bodies.set(row.login, { ...bodies.get(row.login), [row.key]: JSON.parse(row.value) as unknown });
    }
    for (const [login, body] of bodies) {
      settings.set(login, body);
    }
    return settings;
  }

  /** Replaces the person's settings: a key left out of `body` is no longer stored. */
  async save(login: string, body: SettingsBody): Promise<void> {
    await transaction(this.rows.manager.connection, async (manager) => {
      await manager.delete(UserSettingEntity, { login });
      const inserts = Object.entries(body)
        .filter(([, value]) => value !== undefined)
        .map(([key, value]) => ({ login, key, value: JSON.stringify(value) }));
      if (inserts.length > 0) {
        await manager.insert(UserSettingEntity, inserts);
      }
    });
  }
}
