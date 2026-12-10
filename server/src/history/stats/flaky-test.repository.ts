import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { FlakyTestEntity } from './flaky-test.entity';

type FlakyTestDraft = Omit<FlakyTestEntity, 'id'>;

/** The tests that failed and passed on the same code. Records are only added. */
@Injectable()
export class FlakyTestRepository {
  constructor(@InjectRepository(FlakyTestEntity) private readonly rows: Repository<FlakyTestEntity>) {}

  async record(draft: FlakyTestDraft): Promise<void> {
    await this.rows.insert(draft);
  }

  /** The failed and the passing log of the latest record of a test on a run; null when the run has none. */
  async logsOf(runId: string, project: string, test: string): Promise<{ failedLog: string; passedLog: string } | null> {
    const row = await this.rows.findOne({
      select: { failedLog: true, passedLog: true },
      where: { runId, project, test },
      order: { id: 'DESC' },
    });
    return row ? { failedLog: row.failedLog, passedLog: row.passedLog } : null;
  }
}
