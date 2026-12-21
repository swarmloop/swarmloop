import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Not, Repository } from 'typeorm';
import type { FindOptionsWhere } from 'typeorm';
import { FIGURE_RUN_COLUMNS } from '../figures/final-figures';
import type { FigureRun, FinalFigures } from '../figures/final-figures';
import { FinalFiguresStore } from '../figures/final-figures.store';
import { RunEntity } from '../runs/run.entity';
import { readOutcome } from '../run-state';

type RunKind = 'plain' | 'epic' | 'subtask';

/** A finished run with its visits and wait stretches. */
export interface FinishedRun {
  id: number;
  kind: RunKind;
  createdAt: string;
  /**
   * When the run's merge happened, which ends its samples: into its epic for a subtask, into main for a backlog task
   * that no person gave the OK for. Null for any other run, which ends at its last finished step.
   */
  mergedAt: string | null;
  steps: FinalFigures['steps'];
  waits: FinalFigures['waits'];
}

const KINDS: { kind: RunKind; where: FindOptionsWhere<RunEntity> }[] = [
  { kind: 'subtask', where: { parentRunId: Not(IsNull()) } },
  { kind: 'epic', where: { parentRunId: IsNull(), epicAt: Not(IsNull()) } },
  { kind: 'plain', where: { parentRunId: IsNull(), epicAt: IsNull() } },
];

/** The kind of a run: a subtask has a parent, an epic split into subtasks, any other is plain. */
export function kindOf(run: Pick<RunEntity, 'parentRunId' | 'epicAt'>): RunKind {
  if (run.parentRunId !== null) return 'subtask';
  return run.epicAt === null ? 'plain' : 'epic';
}

/** Whether a done run is learned from: a subtask only when it merged, any other run unless it was closed unmerged. */
export function countsForEstimates(kind: RunKind, run: Pick<RunEntity, 'mergeOutcome'>): boolean {
  const outcome = readOutcome(run.mergeOutcome);
  return kind === 'subtask' ? outcome !== null && 'merged' in outcome : !outcome || 'merged' in outcome;
}

/**
 * Whether a run's merge ends its samples. A subtask ends at its merge into its epic. A backlog task ends at its merge into
 * main unless a person gave the OK for it: that wait is for the person and is not measured, so the run ends at its last
 * finished step.
 */
function endsAtMerge(kind: RunKind, run: Pick<FigureRun, 'backlogId' | 'mergeOk'>): boolean {
  return kind === 'subtask' || (run.backlogId !== null && !run.mergeOk);
}

/** The run as the estimate reads it, from its row and its final figures. */
export function finishedRunOf(kind: RunKind, run: FigureRun, figures: FinalFigures): FinishedRun {
  return {
    id: run.id,
    kind,
    createdAt: run.createdAt,
    mergedAt: endsAtMerge(kind, run) ? mergedAt(run.mergeOutcome) : null,
    steps: figures.steps,
    waits: figures.waits,
  };
}

/** Reads the finished runs an estimate is learned from. Reads only; the figures come from the figures store. */
@Injectable()
export class EtaHistoryRepository {
  constructor(
    @InjectRepository(RunEntity) private readonly runs: Repository<RunEntity>,
    private readonly figures: FinalFiguresStore,
  ) {}

  /** For each kind of run, the newest `perKind` runs that are done and were not closed unmerged. */
  async finishedRuns(perKind: number): Promise<FinishedRun[]> {
    const picked: { kind: RunKind; row: FigureRun }[] = [];
    for (const { kind, where } of KINDS) {
      for (const row of await this.newest(kind, where, perKind)) picked.push({ kind, row });
    }
    const figures = await this.figures.of(picked.map(({ row }) => row));
    // A run that left done after it was picked has no figures any more, and is not learned from.
    return picked.flatMap(({ kind, row }) => {
      const made = figures.get(row.key);
      return made ? [finishedRunOf(kind, row, made)] : [];
    });
  }

  private async newest(kind: RunKind, where: FindOptionsWhere<RunEntity>, limit: number): Promise<FigureRun[]> {
    const rows: FigureRun[] = [];
    for (let skip = 0; rows.length < limit; skip += limit) {
      const page = await this.runs.find({
        select: FIGURE_RUN_COLUMNS,
        where: { ...where, status: 'done' },
        order: { createdAt: 'DESC', id: 'DESC' },
        skip,
        take: limit,
      });
      for (const row of page) {
        if (countsForEstimates(kind, row) && rows.length < limit) rows.push(row);
      }
      if (page.length < limit) break;
    }
    return rows;
  }
}

function mergedAt(stored: string | null): string | null {
  const outcome = readOutcome(stored);
  if (!outcome || !('merged' in outcome)) return null;
  return Object.values(outcome.merged).reduce<string | null>(
    (latest, merge) => (latest && latest > merge.at ? latest : merge.at),
    null,
  );
}
