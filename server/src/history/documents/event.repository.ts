import { Injectable, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Clock } from '../../core/clock';
import { LiveHub } from '../../live/live.hub';
import { LoopEventEntity, HttpCallEntity, RunEntity } from '../entities';

/** One loop row with the key of the run it belongs to. */
interface LoopOfRun {
  runKey: string;
  counter: string;
  reason: string;
  createdAt: string;
}

@Injectable()
export class EventRepository {
  constructor(
    private readonly clock: Clock,
    @InjectRepository(LoopEventEntity) private readonly loops: Repository<LoopEventEntity>,
    @InjectRepository(HttpCallEntity) private readonly httpCalls: Repository<HttpCallEntity>,
    @Optional() private readonly live?: LiveHub,
  ) {}

  async recordLoop(run: RunEntity, counter: string, attempt: number, reason: string, detail?: object): Promise<void> {
    await this.loops.save(
      this.loops.create({
        runId: run.id,
        counter,
        attempt,
        reason,
        detail: detail ? JSON.stringify(detail) : null,
        createdAt: this.clock.iso(),
      }),
    );
    this.live?.changed(run.key);
  }

  async listLoops(runId: number): Promise<LoopEventEntity[]> {
    return this.loops.find({ where: { runId }, order: { id: 'ASC' } });
  }

  /** Every loop row of the runs with these keys, in one statement. */
  async loopsOfRuns(runKeys: string[]): Promise<LoopOfRun[]> {
    if (runKeys.length === 0) return [];
    return this.loops
      .createQueryBuilder('loop')
      .innerJoin(RunEntity, 'run', 'run.id = loop.runId')
      .select(['run.key AS runKey', 'loop.counter AS counter', 'loop.reason AS reason', 'loop.createdAt AS createdAt'])
      .where('run.key IN (:...runKeys)', { runKeys })
      .getRawMany<LoopOfRun>();
  }

  async listHttpCalls(runId: number): Promise<HttpCallEntity[]> {
    return this.httpCalls.find({ where: { runId }, order: { id: 'ASC' } });
  }
}
