import { Injectable, Optional } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { Clock } from '../../core/clock';
import { LiveHub } from '../../live/live.hub';
import { write } from '../database/raw-query';
import { transaction } from '../database/transaction';
import {
  addToParent,
  addToQuarter,
  addToTotals,
  NO_SPLIT,
  quarterOf,
  returnFigures,
  returnKindOf,
  runScope,
} from '../kept-figures/figure-writes';
import { isReturn } from '../visits/loop-detail';
import { LoopEventEntity, RunEntity } from '../entities';

@Injectable()
export class EventRepository {
  constructor(
    private readonly clock: Clock,
    @InjectRepository(LoopEventEntity) private readonly loops: Repository<LoopEventEntity>,
    @InjectDataSource() private readonly dataSource: DataSource,
    @Optional() private readonly live?: LiveHub,
  ) {}

  async recordLoop(run: RunEntity, counter: string, attempt: number, reason: string, detail?: object): Promise<void> {
    const createdAt = this.clock.iso();
    const stored = detail ? JSON.stringify(detail) : null;
    await transaction(this.dataSource, async (manager) => {
      const loops = manager.getRepository(LoopEventEntity);
      await loops.save(loops.create({ runId: run.id, counter, attempt, reason, detail: stored, createdAt, kept: 1 }));
      if (!isReturn({ counter })) return;
      await write(manager, `UPDATE runs SET returns = returns + 1 WHERE id = :id`, { id: run.id });
      const scope = await runScope(manager, run.id);
      await addToTotals(manager, scope.scopes, {
        returns: { [counter]: 1 },
        kinds: { [returnKindOf({ counter, reason })]: 1 },
      });
      const split = { ...NO_SPLIT, backlogId: scope.backlogId, milestoneId: scope.milestoneId };
      await addToQuarter(manager, quarterOf(createdAt), split, returnFigures({ counter, reason, detail: stored }));
      if (typeof run.parentRunId === 'number') {
        await addToParent(manager, run.parentRunId, { usd: 0, tokens: 0, returns: 1, activeMs: 0 });
      }
    });
    this.live?.changed({ kind: 'loop', key: run.key });
  }

  async listLoops(runId: number): Promise<LoopEventEntity[]> {
    return this.loops.find({ where: { runId }, order: { id: 'ASC' } });
  }
}
