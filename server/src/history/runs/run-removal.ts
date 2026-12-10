import { Injectable, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { AppConfig } from '../../config/env/env';
import { LiveHub } from '../../live/live.hub';
import { root } from '../files/run-paths';
import { removeStoredFiles } from '../files/stored-files';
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
} from '../entities';

/** Drops the rows of a run and the files swarmloop stored for it. */
@Injectable()
export class RunRemoval {
  constructor(
    private readonly config: AppConfig,
    @InjectRepository(RunEntity) private readonly runs: Repository<RunEntity>,
    @InjectRepository(StepStatEntity) private readonly stepStats: Repository<StepStatEntity>,
    @InjectRepository(ResourceSampleEntity) private readonly samples: Repository<ResourceSampleEntity>,
    @InjectRepository(AgentExchangeEntity) private readonly exchanges: Repository<AgentExchangeEntity>,
    @InjectRepository(HttpCallEntity) private readonly httpCalls: Repository<HttpCallEntity>,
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

  /** Drop this run's rows and the files swarmloop stored for it, `keys` being the keys of every run. The worktrees, agent state and /tmp folders go through RunFolders. */
  async remove(run: RunEntity, keys: string[]): Promise<void> {
    await removeStoredFiles(root(this.config), run.key, keys);
    const stats = await this.stepStats.find({ where: { runId: run.id } });
    const statIds = stats.map((stat) => stat.id);
    if (statIds.length > 0) {
      await this.samples.delete({ stepStatId: In(statIds) });
      await this.exchanges.delete({ stepStatId: In(statIds) });
    }
    await this.httpCalls.delete({ runId: run.id });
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
    this.live?.changed(run.key);
  }
}
