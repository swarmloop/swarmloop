import { Injectable } from '@nestjs/common';
import { In } from 'typeorm';
import { type PhaseTimes, timed } from '../../core/output/phase-times';
import { AgentCallRepository } from '../../history/agent-calls/agent-call.repository';
import { EventRepository } from '../../history/documents/event.repository';
import { FinalFiguresStore } from '../../history/figures/final-figures.store';
import { RunRepository } from '../../history/runs/run.repository';
import { isReturn } from '../../history/visits/loop-detail';

/** What one run spent and how many times a step of it was returned. */
export interface RunFigures {
  usd: number;
  returns: number;
}

/**
 * The cost and the returns of runs. A run that is done has them stored on its row, and they are taken from there; the
 * agent call log and the loop log are read only for the runs that are not done.
 */
@Injectable()
export class DoneFigures {
  constructor(
    private readonly runs: RunRepository,
    private readonly figures: FinalFiguresStore,
    private readonly calls: AgentCallRepository,
    private readonly events: EventRepository,
  ) {}

  /** The figures of each key, as the runs and their logs hold them now. */
  async of(keys: string[], phases?: PhaseTimes): Promise<Map<string, RunFigures>> {
    const answer = new Map<string, RunFigures>();
    const rows = await timed(phases, 'done lately runs', () => this.runs.listRuns({ key: In(keys) }));
    const stored = await timed(phases, 'done lately figures', () => this.figures.of(rows));
    for (const [key, { usd, returns }] of stored) answer.set(key, { usd, returns });
    const open = keys.filter((key) => !stored.has(key));
    const spend = await timed(phases, 'done lately spend', () => this.calls.spendOfRuns(open));
    const loops = await timed(phases, 'done lately returns', () => this.events.loopsOfRuns(open));
    const returns = new Map<string, number>();
    for (const loop of loops.filter(isReturn)) returns.set(loop.runKey, (returns.get(loop.runKey) ?? 0) + 1);
    for (const key of open) answer.set(key, { usd: spend.get(key) ?? 0, returns: returns.get(key) ?? 0 });
    return answer;
  }
}
