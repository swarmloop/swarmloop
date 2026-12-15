import { Injectable } from '@nestjs/common';
import { In } from 'typeorm';
import { type PhaseTimes, timed } from '../../core/output/phase-times';
import { FinalFiguresStore } from '../../history/figures/final-figures.store';
import { RunRepository } from '../../history/runs/run.repository';

/** What one run spent and how many times a step of it was returned. */
interface RunFigures {
  usd: number;
  returns: number;
  /** The first merge request link stored with the final figures; null for a run that is not done or has none. */
  mergeRequest: string | null;
}

/**
 * The cost and the returns of runs. A run that is done has them stored on its row, and they are taken from there; a run
 * that is not done takes them from the money and returns kept on its row.
 */
@Injectable()
export class DoneFigures {
  constructor(
    private readonly runs: RunRepository,
    private readonly figures: FinalFiguresStore,
  ) {}

  /** The figures of each key, as the runs and their logs hold them now. */
  async of(keys: string[], phases?: PhaseTimes): Promise<Map<string, RunFigures>> {
    const answer = new Map<string, RunFigures>();
    const rows = await timed(phases, 'done lately runs', () => this.runs.listRuns({ key: In(keys) }));
    const stored = await timed(phases, 'done lately figures', () => this.figures.of(rows));
    for (const [key, { usd, returns, mergeRequests }] of stored) {
      answer.set(key, { usd, returns, mergeRequest: mergeRequests[0] ?? null });
    }
    const open = keys.filter((key) => !stored.has(key));
    const byKey = new Map(rows.map((row) => [row.key, row]));
    for (const key of open)
      answer.set(key, {
        usd: byKey.get(key)?.spentUsd ?? 0,
        returns: byKey.get(key)?.returns ?? 0,
        mergeRequest: null,
      });
    return answer;
  }
}
