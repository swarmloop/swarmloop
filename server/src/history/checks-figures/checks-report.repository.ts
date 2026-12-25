import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { LessThan, Repository } from 'typeorm';
import { insertedOnce } from '../database/transaction';
import { ChecksReportEntity } from './checks-report.entity';

/** The checks reports of a backlog, one per event key. */
@Injectable()
export class ChecksReportRepository {
  constructor(@InjectRepository(ChecksReportEntity) private readonly rows: Repository<ChecksReportEntity>) {}

  byKey(backlogId: number, eventKey: string): Promise<ChecksReportEntity | null> {
    return this.rows.findOneBy({ backlogId, eventKey });
  }

  /** The newest report of the repository stored before the time, or null when there is none. */
  latestBefore(backlogId: number, repository: string, createdAt: string): Promise<ChecksReportEntity | null> {
    return this.rows.findOne({
      where: { backlogId, repository, createdAt: LessThan(createdAt) },
      order: { createdAt: 'DESC', id: 'DESC' },
    });
  }

  /** True when the report was stored, false when its event key already holds one. */
  store(row: Omit<ChecksReportEntity, 'id'>): Promise<boolean> {
    return insertedOnce(this.rows.manager, (inner) => inner.insert(ChecksReportEntity, row));
  }
}
