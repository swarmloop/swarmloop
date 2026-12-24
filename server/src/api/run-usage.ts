import { Injectable, Optional } from '@nestjs/common';
import type { RunEntity } from '../history/entities';
import { RunRepository } from '../history/runs/run.repository';
import { LiveHub } from '../live/live.hub';
import { usageFigures } from './run-view/flow/flow';

/** A run's spend, tokens and peaks as totals (stored plus open), and the time its subtasks' agents worked, read without building the run page. */
export interface LiveRunUsage {
  key: string;
  tokens: number;
  usd: number;
  cpuPeak: number;
  memPeak: number;
  /** The run's kept subtasks_active_ms: 0 on a run with no subtask runs. */
  workedMs: number;
}

/** The spend, tokens and peaks of a run and of its parent, read without building the run page. */
@Injectable()
export class RunUsageReader {
  constructor(
    private readonly runs: RunRepository,
    @Optional() private readonly live?: LiveHub,
  ) {}

  /** The entry of the run, and of its parent when it is a subtask. A missing run gives none. */
  async entries(key: string): Promise<LiveRunUsage[]> {
    const run = await this.runs.findRun(key);
    if (!run) {
      return [];
    }
    const entries = [this.entryOf(run)];
    const parent = run.parentRunId === null ? null : await this.runs.findById(run.parentRunId);
    if (parent) {
      entries.push(this.entryOf(parent));
    }
    return entries;
  }

  private entryOf(run: RunEntity): LiveRunUsage {
    const figures = usageFigures(run, this.live?.peaksOf(run.key) ?? { cpuPeak: 0, memPeak: 0 });
    return { key: run.key, ...figures, workedMs: run.subtasksActiveMs };
  }
}
