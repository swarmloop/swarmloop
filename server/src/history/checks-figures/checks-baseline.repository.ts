import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { ChecksBaselineEntity } from './checks-baseline.entity';
import { ChecksPendingRunEntity } from './checks-pending-run.entity';

/** The baseline of each repository of a backlog, which its next checks report is compared with, and the runs the pass has not looked at. */
@Injectable()
export class ChecksBaselineRepository {
  constructor(
    @InjectRepository(ChecksBaselineEntity) private readonly rows: Repository<ChecksBaselineEntity>,
    @InjectRepository(ChecksPendingRunEntity) private readonly pending: Repository<ChecksPendingRunEntity>,
  ) {}

  read(backlogId: number, repository: string): Promise<ChecksBaselineEntity | null> {
    return this.rows.findOneBy({ backlogId, repository });
  }

  /** Stores the baseline of the backlog's repository, replacing the one it had. */
  async save(row: Omit<ChecksBaselineEntity, 'id'>): Promise<void> {
    await this.rows.upsert(row, ['backlogId', 'repository']);
  }

  /** Takes the runs the pass handled off the list of runs it has not looked at, in one statement. */
  async dropPending(runIds: number[]): Promise<void> {
    if (runIds.length > 0) await this.pending.delete({ runId: In(runIds) });
  }
}
