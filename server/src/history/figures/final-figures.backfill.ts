import { Injectable, Logger } from '@nestjs/common';
import type { OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, IsNull, LessThan } from 'typeorm';
import { RunEntity } from '../runs/run.entity';
import { FIGURE_RUN_COLUMNS } from './final-figures';
import { FIGURES_BATCH, FinalFiguresStore } from './final-figures.store';
import { backgroundWork } from '../../core/runtime/background-work';

/** How long the pass waits between two batches, so the server answers requests meanwhile. */
const PAUSE_MS = 200;

/**
 * Works out the final figures of the runs that were done before figures were stored, newest first, in small batches
 * with a pause between them. One pass starts with the server; a batch that fails ends it, and the next start goes on.
 * A reader that meets a run the pass has not reached works its figures out itself, through the same store.
 */
@Injectable()
export class FinalFiguresBackfill implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(FinalFiguresBackfill.name);
  private readonly work = backgroundWork.owner('FinalFiguresBackfill');
  private closed = false;
  private pause: { timer: NodeJS.Timeout; wake: () => void } | null = null;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly store: FinalFiguresStore,
  ) {}

  onApplicationBootstrap(): void {
    void this.work.track(this.run());
  }

  /** Stops the pause and waits for the batch in hand. */
  async onModuleDestroy(): Promise<void> {
    this.closed = true;
    if (this.pause) {
      clearTimeout(this.pause.timer);
      this.pause.wake();
    }
    await this.work.settled();
  }

  private async run(): Promise<void> {
    try {
      let below: number | null = null;
      while (!this.closed) {
        const rows: RunEntity[] = await this.dataSource.getRepository(RunEntity).find({
          select: FIGURE_RUN_COLUMNS,
          where: { status: 'done', finalFigures: IsNull(), ...(below === null ? {} : { id: LessThan(below) }) },
          order: { id: 'DESC' },
          take: FIGURES_BATCH,
        });
        if (rows.length === 0) return;
        await this.store.of(rows);
        if (rows.length < FIGURES_BATCH) return;
        below = rows[rows.length - 1].id;
        await this.rest();
      }
    } catch (error) {
      this.logger.warn(
        `Final figures of finished runs stopped: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private rest(): Promise<void> {
    // Closed while the batch was stored: no pause is set for the close to wake.
    if (this.closed) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pause = null;
        resolve();
      }, PAUSE_MS);
      this.pause = { timer, wake: resolve };
    });
  }
}
