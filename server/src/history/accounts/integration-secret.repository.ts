import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { IntegrationSecretEntity } from './connection-entities';

/** The stored secrets of the Connections page. It holds ciphertext and metadata; sealing and opening are not its job. */
@Injectable()
export class IntegrationSecretRepository {
  constructor(@InjectRepository(IntegrationSecretEntity) private readonly rows: Repository<IntegrationSecretEntity>) {}

  find(id: string): Promise<IntegrationSecretEntity | null> {
    return this.rows.findOneBy({ id });
  }

  /** The rows with these ids in one read; an id with no row is absent, and no ids read nothing. */
  async findMany(ids: readonly string[]): Promise<IntegrationSecretEntity[]> {
    return ids.length === 0 ? [] : this.rows.findBy({ id: In([...ids]) });
  }

  /** Inserts the row, or replaces the earlier row of the same id. */
  async save(row: IntegrationSecretEntity): Promise<void> {
    await this.rows.save(row);
  }

  async delete(id: string): Promise<void> {
    await this.rows.delete({ id });
  }

  async update(id: string, patch: Partial<Omit<IntegrationSecretEntity, 'id'>>): Promise<void> {
    await this.rows.update({ id }, patch);
  }
}
