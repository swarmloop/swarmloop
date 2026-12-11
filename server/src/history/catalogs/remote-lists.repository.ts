import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { RemoteListEntity } from './tables';

@Injectable()
export class RemoteListsRepository {
  constructor(@InjectRepository(RemoteListEntity) private readonly rows: Repository<RemoteListEntity>) {}

  async find(login: string, host: string): Promise<RemoteListEntity | null> {
    return this.rows.findOne({ where: { host, login } });
  }

  /** Stores a list read from the host: the refresh and the try are at `at` and the failure is cleared. */
  async saveList(
    login: string,
    host: string,
    list: { repositories: string; owners: string },
    at: string,
  ): Promise<void> {
    const row = await this.rowOf(login, host);
    row.repositories = list.repositories;
    row.owners = list.owners;
    row.refreshedAt = at;
    row.triedAt = at;
    row.failure = null;
    await this.rows.save(row);
  }

  /** Stores a failed try; the old list stays. */
  async saveFailure(login: string, host: string, failure: string, at: string): Promise<void> {
    const row = await this.rowOf(login, host);
    row.triedAt = at;
    row.failure = failure;
    await this.rows.save(row);
  }

  /** Adds a repository to the stored list, for one the list does not have yet.  */
  async addRepository(login: string, host: string, repository: object): Promise<void> {
    const row = await this.rowOf(login, host);
    row.repositories = JSON.stringify([...(JSON.parse(row.repositories) as unknown[]), repository]);
    await this.rows.save(row);
  }

  private async rowOf(login: string, host: string): Promise<RemoteListEntity> {
    return (
      (await this.find(login, host)) ??
      this.rows.create({
        host,
        login,
        repositories: '[]',
        owners: '[]',
        refreshedAt: null,
        triedAt: null,
        failure: null,
      })
    );
  }
}
