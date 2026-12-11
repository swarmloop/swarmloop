import { Injectable } from '@nestjs/common';
import type { OnModuleDestroy } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, In } from 'typeorm';
import { AgentCallRepository } from '../agent-calls/agent-call.repository';
import { DocumentRepository } from '../documents/document.repository';
import { EventRepository } from '../documents/event.repository';
import { MERGE_REQUEST, mergeRequestUrls } from '../documents/merge-request-blocks';
import { RunEntity } from '../runs/run.entity';
import { RunRepository } from '../runs/run.repository';
import { isReturn } from '../visits/loop-detail';
import { waitsOfRuns } from '../waits/wait-stretches';
import { FIGURE_RUN_COLUMNS, readFinalFigures, writeFinalFigures } from './final-figures';
import type { FigureRun, FinalFigures } from './final-figures';
import { stepsOfRuns } from './finished-steps';

/** How many runs are worked out in one read of each kind of row. */
export const FIGURES_BATCH = 20;

/** Whether every wait of the figures has an end; figures with a wait still open are never stored. */
function waitsClosed(figures: FinalFigures): boolean {
  return figures.waits.every((wait) => wait.to !== null);
}

/**
 * The one place the final figures of a done run are worked out. A run that is done and has none gets them here, in one
 * queue, and they are stored on its row without a run change or notice, once its waits are closed; a run with a wait
 * still open has them worked out for each answer and none stored. A run that has them is read from its row. The
 * listeners hear each change of a done run the wait log sees, with the run's figures.
 */
@Injectable()
export class FinalFiguresStore implements OnModuleDestroy {
  private readonly listeners: ((run: FigureRun, figures: FinalFigures | null) => void)[] = [];
  private tail: Promise<unknown> = Promise.resolve();

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly runs: RunRepository,
    private readonly calls: AgentCallRepository,
    private readonly events: EventRepository,
    private readonly documents: DocumentRepository,
  ) {}

  /** Calls `listener` with a run and its figures each time `seen` is told of it, with none for a run that is not done; the result stops the calls. */
  onRunSeen(listener: (run: FigureRun, figures: FinalFigures | null) => void): () => void {
    this.listeners.push(listener);
    return () => {
      const at = this.listeners.indexOf(listener);
      if (at >= 0) this.listeners.splice(at, 1);
    };
  }

  /**
   * A change of a run: works its figures out when it is done and has none, and tells the listeners the run as it is
   * now, with its figures, or with none when it is not done (a run that left done).
   */
  async seen(run: FigureRun): Promise<void> {
    const made = run.status === 'done' ? ((await this.of([run])).get(run.key) ?? null) : null;
    for (const listener of [...this.listeners]) listener(run, made);
  }

  async onModuleDestroy(): Promise<void> {
    await this.tail;
  }

  /** The figures of the done runs among `runs`, by run key. A run that is not done has none. */
  async of(runs: readonly FigureRun[]): Promise<Map<string, FinalFigures>> {
    const figures = new Map<string, FinalFigures>();
    const missing: FigureRun[] = [];
    for (const run of runs) {
      if (run.status !== 'done') continue;
      const kept = readFinalFigures(run);
      if (kept) figures.set(run.key, kept);
      else missing.push(run);
    }
    if (missing.length === 0) return figures;
    const worked = await this.enqueue(() => this.workOut(missing));
    for (const [key, made] of worked) figures.set(key, made);
    return figures;
  }

  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const next = this.tail.then(work);
    this.tail = next.catch(() => undefined);
    return next;
  }

  /**
   * Reads the runs again, as the queue's turn finds them, and works out the figures of those still done without. Figures
   * are stored once, so a run with a wait still open gets them for this answer only; the wait log stores them once it
   * has closed the wait.
   */
  private async workOut(runs: readonly FigureRun[]): Promise<Map<string, FinalFigures>> {
    const figures = new Map<string, FinalFigures>();
    const rows = await this.dataSource.getRepository(RunEntity).find({
      select: FIGURE_RUN_COLUMNS,
      where: { id: In(runs.map((run) => run.id)) },
    });
    const todo: FigureRun[] = [];
    for (const row of rows) {
      if (row.status !== 'done') continue;
      const kept = readFinalFigures(row);
      if (kept) figures.set(row.key, kept);
      else todo.push(row);
    }
    for (let from = 0; from < todo.length; from += FIGURES_BATCH) {
      const batch = todo.slice(from, from + FIGURES_BATCH);
      const worked = await this.compute(batch);
      for (const run of batch) {
        const made = worked.get(run.key) as FinalFigures;
        figures.set(run.key, made);
        if (waitsClosed(made)) await this.runs.storeFinalFigures(run.id, run.doneAt, writeFinalFigures(made));
      }
    }
    return figures;
  }

  private async compute(runs: readonly FigureRun[]): Promise<Map<string, FinalFigures>> {
    const ids = runs.map((run) => run.id);
    const keys = runs.map((run) => run.key);
    const [spend, loops, requests, durations, steps, waits] = await Promise.all([
      this.calls.spendOfRuns(keys),
      this.events.loopsOfRuns(keys),
      this.documents.latestDocuments(ids, [MERGE_REQUEST]),
      this.runs.durationByRun(ids),
      stepsOfRuns(this.dataSource.manager, ids),
      waitsOfRuns(this.dataSource.manager, ids),
    ]);
    const returns = new Map<string, number>();
    for (const loop of loops.filter(isReturn)) returns.set(loop.runKey, (returns.get(loop.runKey) ?? 0) + 1);
    const bodies = new Map(requests.map((document) => [document.runId, document.body]));
    return new Map(
      runs.map((run) => [
        run.key,
        {
          usd: spend.get(run.key) ?? 0,
          elapsedMs: Math.max(0, Date.parse(run.doneAt ?? run.updatedAt) - Date.parse(run.createdAt)),
          durationMs: durations.get(run.id) ?? 0,
          returns: returns.get(run.key) ?? 0,
          mergeRequests: mergeRequestUrls(bodies.get(run.id)),
          steps: steps.get(run.id) ?? [],
          waits: (waits.get(run.id) ?? []).map((wait) => ({ from: wait.startedAt, to: wait.endedAt })),
        },
      ]),
    );
  }
}
