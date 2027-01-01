import { Injectable, Logger, Optional } from '@nestjs/common';
import type { OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, In, IsNull, Not } from 'typeorm';
import type { EntityManager } from 'typeorm';
import { etaPhase } from '../../contract/views/eta';
import { Clock } from '../../core/clock';
import { backgroundWork } from '../../core/runtime/background-work';
import { LiveHub } from '../../live/live.hub';
import { FIGURE_RUN_COLUMNS, type SeenRun } from '../figures/final-figures';
import { FinalFiguresStore } from '../figures/final-figures.store';
import { RunEntity } from '../runs/run.entity';
import { storedRowOf } from '../runs/run-read';
import { storedState } from '../run-state';
import { RunWaitEntity } from './run-wait.entity';

/**
 * Keeps the stretches in which a run waited for a person, for its planner or for a next try. It follows the live change notices,
 * reads the run's own columns and writes only `run_waits`; it never changes a run and sends no notice. It is also the
 * one that sees every change of a run, so it has the final figures of a done run worked out, once, when it has none,
 * and tells the figures store about the change, a run that left done included.
 */
@Injectable()
export class RunWaitLog implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(RunWaitLog.name);
  private readonly work = backgroundWork.owner('RunWaitLog');
  private stop: (() => void) | null = null;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly clock: Clock,
    private readonly figures: FinalFiguresStore,
    @Optional() private readonly live?: LiveHub,
  ) {
    // A status change writes no run row, and the run change of the same write already brought its wait.
    this.stop =
      this.live?.onChanged((change) => {
        if (change.kind !== 'status') this.enqueue(() => this.observe(change.key, storedRowOf(change)));
      }) ?? null;
  }

  /** Looks at every run that has not ended or still has an open stretch, so a wait that began while the server was down is still counted. */
  onApplicationBootstrap(): void {
    this.enqueue(async () => {
      const stale = await this.dataSource.getRepository(RunWaitEntity).find({
        select: { runId: true },
        where: { endedAt: IsNull() },
      });
      const open = await this.dataSource.getRepository(RunEntity).find({
        select: { key: true },
        where: [{ status: Not('done') }, { id: In(stale.map((wait) => wait.runId)) }],
      });
      for (const { key } of open) {
        await this.observe(key);
      }
    });
  }

  async onModuleDestroy(): Promise<void> {
    this.stop?.();
    this.stop = null;
    await this.work.close();
  }

  private enqueue(work: () => Promise<void>): void {
    void this.work.queue(work).catch((error: unknown) => {
      this.logger.warn(`Wait log failed: ${error instanceof Error ? error.message : String(error)}`);
    });
  }

  /** Looks at the run `key`: at the row a change carried, or at the row read by its key when there is none. */
  private async observe(key: string, stored?: RunEntity): Promise<void> {
    const run = await this.record(this.dataSource.manager, key, stored);
    if (run) await this.figures.seen(run);
  }

  /** Brings the run's open stretch in line with its state. Gives the run as seen, or null when there is none. */
  private async record(manager: EntityManager, key: string, stored?: RunEntity): Promise<SeenRun | null> {
    const run =
      stored ??
      (await manager.findOne(RunEntity, {
        select: { ...FIGURE_RUN_COLUMNS, state: true, stateReason: true, currentStep: true, stepStartedAt: true },
        where: { key },
      }));
    if (!run) return null;
    const { state, reason } = storedState(run);
    const phase = etaPhase(state, reason);
    const open = await manager.findOne(RunWaitEntity, { where: { runId: run.id, endedAt: IsNull() } });
    const waiting = phase === 'person' || phase === 'held' || phase === 'timed';
    if (open && waiting && open.kind === phase && open.code === (reason?.code ?? null)) return run;
    const at = new Date(this.clock.now()).toISOString();
    if (open) await manager.update(RunWaitEntity, { id: open.id }, { endedAt: at });
    if (waiting) {
      await manager.insert(RunWaitEntity, { runId: run.id, kind: phase, code: reason?.code ?? null, startedAt: at });
    }
    return run;
  }
}
