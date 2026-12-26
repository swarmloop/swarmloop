import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { rows } from '../database/raw-query';
import { FlakyTestEntity } from './flaky-test.entity';

type FlakyTestDraft = Omit<FlakyTestEntity, 'id'>;

/** The tests that failed and passed on the same code. Records are only added. */
@Injectable()
export class FlakyTestRepository {
  constructor(@InjectRepository(FlakyTestEntity) private readonly rows: Repository<FlakyTestEntity>) {}

  async record(draft: FlakyTestDraft): Promise<void> {
    await this.rows.insert(draft);
  }

  /** The test and the failed log of each given record: one read by the primary key, and no other column. */
  async failedLogs(ids: number[]): Promise<Array<{ id: number; test: string; failedLog: string }>> {
    if (ids.length === 0) return [];
    return rows<{ id: number; test: string; failedLog: string }>(
      this.rows.manager,
      'SELECT id, test, failed_log AS "failedLog" FROM flaky_tests WHERE id IN (:...ids) ORDER BY id',
      { ids },
    );
  }
}
