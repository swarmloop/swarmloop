import type { FindOptionsSelect } from 'typeorm';
import type { StoredStateColumns } from '../run-state';
import type { RunEntity } from '../runs/run.entity';
import type { FinishedStep } from './finished-steps';

/** What a run's own rows add up to once it is done: the figures the lists, the backlog page and the estimate show of it. */
export interface FinalFigures {
  /** What the run's rows in the call log cost. */
  usd: number;
  /** From the run's creation to its done time. */
  elapsedMs: number;
  /** The active time of the run's steps. */
  durationMs: number;
  /** How many times a step sent the run back. */
  returns: number;
  mergeRequests: string[];
  /** The step entries and the wait stretches the estimate is learned from. */
  steps: FinishedStep[];
  waits: { from: string; to: string | null }[];
}

/** The columns of a run row that its final figures are worked out and stored from. */
export type FigureRun = Pick<
  RunEntity,
  | 'id'
  | 'key'
  | 'status'
  | 'createdAt'
  | 'updatedAt'
  | 'doneAt'
  | 'parentRunId'
  | 'epicAt'
  | 'backlogId'
  | 'mergeOk'
  | 'mergeOutcome'
  | 'finalFigures'
  | 'spentUsd'
  | 'activeMs'
  | 'returns'
>;

/** A run as the wait log hears it: its figure columns, its state and the step it is in. */
export type SeenRun = FigureRun & StoredStateColumns & Pick<RunEntity, 'currentStep' | 'stepStartedAt'>;

export const FIGURE_RUN_COLUMNS: FindOptionsSelect<RunEntity> = {
  id: true,
  key: true,
  status: true,
  createdAt: true,
  updatedAt: true,
  doneAt: true,
  parentRunId: true,
  epicAt: true,
  backlogId: true,
  mergeOk: true,
  mergeOutcome: true,
  finalFigures: true,
  spentUsd: true,
  activeMs: true,
  returns: true,
};

/** The figures a row stores; null for a run with none, or whose stored text cannot be read. */
export function readFinalFigures(run: Pick<RunEntity, 'finalFigures'>): FinalFigures | null {
  if (run.finalFigures === null) return null;
  try {
    return JSON.parse(run.finalFigures) as FinalFigures;
  } catch {
    return null;
  }
}

export function writeFinalFigures(figures: FinalFigures): string {
  return JSON.stringify(figures);
}
