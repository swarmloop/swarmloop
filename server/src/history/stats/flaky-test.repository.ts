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
}
