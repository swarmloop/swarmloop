import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ChecksBaselineEntity } from './checks-baseline.entity';

/** The baseline of each repository of a backlog, which its next checks report is compared with. */
@Injectable()
export class ChecksBaselineRepository {
  constructor(@InjectRepository(ChecksBaselineEntity) private readonly rows: Repository<ChecksBaselineEntity>) {}

  read(backlogId: number, repository: string): Promise<ChecksBaselineEntity | null> {
    return this.rows.findOneBy({ backlogId, repository });
  }

  /** Stores the baseline of the backlog's repository, replacing the one it had. */
  async save(row: Omit<ChecksBaselineEntity, 'id'>): Promise<void> {
    await this.rows.upsert(row, ['backlogId', 'repository']);
  }
}
