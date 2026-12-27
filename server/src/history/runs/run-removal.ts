import { Injectable, Optional } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, In } from 'typeorm';
import { AppConfig } from '../../config/env/env';
import { Clock } from '../../core/clock';
import { runFolder } from '../../core/files/run-folder';
import { LiveHub } from '../../live/live.hub';
import { AgentCallTextRepository } from '../agent-calls/agent-call-text.repository';
import { write } from '../database/raw-query';
import { transaction } from '../database/transaction';
import { takeBackRun } from '../kept-figures/run-takeback';
import { UnitReads } from '../kept-figures/units/unit-reads';
import { removeTreeAsync, root } from '../files/run-paths';
import { CiJobEntity } from '../checks-figures/ci-job.entity';
import { ChecksPendingRunEntity } from '../checks-figures/checks-pending-run.entity';
import { FlakyTestEntity } from '../stats/flaky-test.entity';
import { RunWaitEntity } from '../waits/run-wait.entity';
import { RunDependencyRepository } from './dependencies/run-dependency.repository';
import {
  RunEntity,
  StepStatEntity,
  CheckCommandEntity,
  ResourceSampleEntity,
  AgentExchangeEntity,
  DocumentEntity,
  LoopEventEntity,
  FlowEntity,
  PasteEntity,
  CommandEntity,
  StepEventEntity,
} from '../entities';

/** Drops the rows of a run and the files swarmloop stored for it. */
@Injectable()
export class RunRemoval {
  constructor(
    private readonly config: AppConfig,
    private readonly clock: Clock,
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly callTexts: AgentCallTextRepository,
    private readonly dependencies: RunDependencyRepository,
    private readonly units: UnitReads,
    @Optional() private readonly live?: LiveHub,
  ) {}

  /**
   * Drops the heavy detail rows of a run in one transaction and records `files_removed_at`: its step events with their
   * tool outputs, the texts of its agent calls, and its resource samples. The run, its step summaries,
   * the call rows without texts, its documents and the backlog stay.
   */
  async removeDetails(run: RunEntity): Promise<void> {
    await transaction(this.dataSource, async (manager) => {
      const statIds = (await manager.find(StepStatEntity, { where: { runId: run.id }, select: { id: true } })).map(
        (stat) => stat.id,
      );
      await write(
        manager,
        `DELETE FROM step_event_outputs WHERE event_id IN (SELECT id FROM step_events WHERE run_id = :runId)`,
        {
          runId: run.id,
        },
      );
      await manager.delete(StepEventEntity, { runId: run.id });
      await this.callTexts.removeOfStats(statIds, manager);
      if (statIds.length > 0) {
        await manager.delete(ResourceSampleEntity, { stepStatId: In(statIds) });
      }
      await manager.update(RunEntity, { id: run.id }, { filesRemovedAt: new Date(this.clock.now()).toISOString() });
    });
  }

  /**
   * Drop this run's rows and its run folder, found by its path. The worktrees, agent state and /tmp folders go through
   * RunFolders. A backlog task is its run's row, so its files, held under their own owner, go with it.
   */
  async remove(run: RunEntity): Promise<void> {
    await removeTreeAsync(runFolder(root(this.config), run.key));
    if (run.attachmentsOwner !== null && run.attachmentsOwner !== run.key) {
      await removeTreeAsync(runFolder(root(this.config), run.attachmentsOwner));
    }
    await this.removeDetails(run);
    await this.dependencies.removeRun(run.id);
    const scope = await this.units.scopesOf([run.key]);
    await transaction(this.dataSource, async (manager) => {
      await takeBackRun(manager, run.id);
      const stats = await manager.find(StepStatEntity, { where: { runId: run.id }, select: { id: true } });
      if (stats.length > 0) {
        await manager.delete(AgentExchangeEntity, { stepStatId: In(stats.map((stat) => stat.id)) });
      }
      await write(manager, `DELETE FROM agent_steps WHERE owner_key = :key`, { key: run.key });
      await manager.delete(StepStatEntity, { runId: run.id });
      await manager.delete(DocumentEntity, { runId: run.id });
      await manager.delete(LoopEventEntity, { runId: run.id });
      await manager.delete(FlowEntity, { runId: run.id });
      await manager.delete(PasteEntity, { runKey: run.key });
      await manager.delete(CommandEntity, { runId: run.id });
      await manager.delete(CheckCommandEntity, { runId: run.id });
      await manager.delete(CiJobEntity, { runId: run.id });
      await manager.delete(ChecksPendingRunEntity, { runId: run.id });
      await manager.delete(FlakyTestEntity, { runId: run.key });
      await manager.delete(RunWaitEntity, { runId: run.id });
      await manager.delete(RunEntity, { id: run.id });
    });
    this.live?.clearSpend(run.key);
    this.live?.changed({ kind: 'removed', key: run.key, scope });
  }
}
