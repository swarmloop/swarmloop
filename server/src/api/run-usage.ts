import { Injectable, Optional } from '@nestjs/common';
import { Clock } from '../core/clock';
import type { RunEntity } from '../history/entities';
import { RunRepository } from '../history/runs/run.repository';
import { LiveHub } from '../live/live.hub';
import { PipelineService } from '../pipeline/pipeline.service';
import { epicTotal } from '../steps/shared/epics/epic-total';
import { usageFigures } from './run-view/flow/flow';
import { shownRun } from './run-view/own-state';

/** A run's spend, tokens and peaks as totals (stored plus open), read without building the run page. */
export interface LiveRunUsage {
  key: string;
  tokens: number;
  usd: number;
  cpuPeak: number;
  memPeak: number;
  /** Set only on a run with subtask runs. */
  epic?: { usd: number; durationMs: number };
}

/** The spend, tokens and peaks of a run and of its parent, read without building the run page. */
@Injectable()
export class RunUsageReader {
  constructor(
    private readonly runs: RunRepository,
    private readonly pipeline: PipelineService,
    private readonly clock: Clock,
    @Optional() private readonly live?: LiveHub,
  ) {}

  /** The entry of the run, and of its parent when it is a subtask. A missing run gives none. */
  async entries(key: string): Promise<LiveRunUsage[]> {
    const run = await this.runs.findRun(key);
    if (!run) {
      return [];
    }
    const entries = [await this.entryOf(run)];
    const parent = run.parentRunId === null ? null : await this.runs.findById(run.parentRunId);
    if (parent) {
      entries.push(await this.entryOf(parent));
    }
    return entries;
  }

  private async entryOf(run: RunEntity): Promise<LiveRunUsage> {
    const shown = shownRun(run, (held) => this.pipeline.claimed(held));
    const figures = usageFigures(run, this.live?.peaksOf(run.key) ?? { cpuPeak: 0, memPeak: 0 });
    const children = await this.runs.childLines(run);
    return { key: run.key, ...figures, ...epicTotal(shown, children, (line) => line.spentUsd, this.clock.now()) };
  }
}
