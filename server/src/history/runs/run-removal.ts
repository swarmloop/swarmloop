import { Injectable, Optional } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, In, Repository } from 'typeorm';
import { AppConfig } from '../../config/env/env';
import { Clock } from '../../core/clock';
import { runFolder } from '../../core/files/run-folder';
import { LiveHub } from '../../live/live.hub';
import { AgentCallTextRepository } from '../agent-calls/agent-call-text.repository';
import { write } from '../database/raw-query';
import { transaction } from '../database/transaction';
import { removeTreeAsync, root } from '../files/run-paths';
import { RunWaitEntity } from '../waits/run-wait.entity';
import { RunDependencyRepository } from './dependencies/run-dependency.repository';
import {
  RunEntity,
  StepStatEntity,
  CheckCommandEntity,
  ResourceSampleEntity,
  AgentExchangeEntity,
  HttpCallEntity,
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
    @InjectRepository(RunEntity) private readonly runs: Repository<RunEntity>,
    @InjectRepository(StepStatEntity) private readonly stepStats: Repository<StepStatEntity>,
    @InjectRepository(AgentExchangeEntity) private readonly exchanges: Repository<AgentExchangeEntity>,
    @InjectRepository(DocumentEntity) private readonly documents: Repository<DocumentEntity>,
    @InjectRepository(LoopEventEntity) private readonly loops: Repository<LoopEventEntity>,
    @InjectRepository(FlowEntity) private readonly flows: Repository<FlowEntity>,
    @InjectRepository(PasteEntity) private readonly pastes: Repository<PasteEntity>,
    @InjectRepository(CommandEntity) private readonly commands: Repository<CommandEntity>,
    @InjectRepository(CheckCommandEntity) private readonly checkCommands: Repository<CheckCommandEntity>,
    @InjectRepository(RunWaitEntity) private readonly waits: Repository<RunWaitEntity>,
    private readonly dependencies: RunDependencyRepository,
    @Optional() private readonly live?: LiveHub,
  ) {}

  /**
   * Drops the heavy detail rows of a run in one transaction and records `files_removed_at`: its step events with their
   * tool outputs, the texts of its agent calls, its resource samples and its HTTP calls. The run, its step summaries,
   * the call rows without texts, its documents and the backlog stay.
   */
  async removeDetails(run: RunEntity): Promise<void> {
    await transaction(this.dataSource, async (manager) => {
      const statIds = (await manager.find(StepStatEntity, { where: { runId: run.id }, select: { id: true } })).map(
        (stat) => stat.id,
      );
      await write(manager, `DELETE FROM step_event_outputs WHERE event_id IN (SELECT id FROM step_events WHERE run_id = :runId)`, {
        runId: run.id,
      });
      await manager.delete(StepEventEntity, { runId: run.id });
      await this.callTexts.removeOfStats(statIds, manager);
      if (statIds.length > 0) {
        await manager.delete(ResourceSampleEntity, { stepStatId: In(statIds) });
      }
      await manager.delete(HttpCallEntity, { runId: run.id });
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
    const stats = await this.stepStats.find({ where: { runId: run.id } });
    const statIds = stats.map((stat) => stat.id);
    if (statIds.length > 0) {
      await this.exchanges.delete({ stepStatId: In(statIds) });
    }
    await write(this.dataSource, `DELETE FROM agent_steps WHERE owner_key = :key`, { key: run.key });
    await this.stepStats.delete({ runId: run.id });
    await this.documents.delete({ runId: run.id });
    await this.loops.delete({ runId: run.id });
    await this.flows.delete({ runId: run.id });
    await this.pastes.delete({ runKey: run.key });
    await this.commands.delete({ runId: run.id });
    await this.checkCommands.delete({ runId: run.id });
    await this.waits.delete({ runId: run.id });
    await this.dependencies.removeRun(run.id);
    await this.runs.delete({ id: run.id });
    this.live?.clearSpend(run.key);
    this.live?.changed({ kind: 'removed', key: run.key });
  }
}
