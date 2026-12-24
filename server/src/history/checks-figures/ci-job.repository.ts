import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { CiJobEntity } from './ci-job.entity';

/** The jobs of a run's finished CI. A job is kept once per run, project and job id. */
@Injectable()
export class CiJobRepository {
  constructor(@InjectRepository(CiJobEntity) private readonly rows: Repository<CiJobEntity>) {}

  /** Stores the jobs in one statement. A job the run already has is left as it is. */
  async keep(rows: Omit<CiJobEntity, 'id'>[]): Promise<void> {
    if (rows.length === 0) return;
    await this.rows.createQueryBuilder().insert().values(rows).orIgnore().execute();
  }
}
