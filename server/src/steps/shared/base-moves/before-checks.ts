import { Injectable } from '@nestjs/common';
import { RunStop } from '../../../agent/run/stop';
import { AppConfig } from '../../../config/env/env';
import { EventRepository } from '../../../history/documents/event.repository';
import { RunRepository } from '../../../history/runs/run.repository';
import type { StepResult } from '../../contract/step-contract';
import { RunRebase } from '../../run-rebase';
import type { StepContext } from '../../step-core';
import { moveOnConflict } from './conflict-move';
import { TargetMerge } from './target-merge';

/**
 * The first thing a checks visit does: it asks whether the run's work still merges into its target. When it does not,
 * the run takes the one automatic rebase before any command runs: a clean move resumes checks on the moved head
 * (RunRebase's 'resume'), a conflict goes to implement. Null means checks go on.
 */
@Injectable()
export class BeforeChecksMove {
  constructor(
    private readonly target: TargetMerge,
    private readonly runs: RunRepository,
    private readonly events: EventRepository,
    private readonly rebase: RunRebase,
    private readonly runStop: RunStop,
    private readonly config: AppConfig,
  ) {}

  async check(ctx: StepContext, repos: string[]): Promise<StepResult | null> {
    const run = ctx.opened.run;
    const { conflicts, unchecked } = await this.target.read(run, repos);
    for (const { repo, reason } of unchecked) {
      await ctx.activity(`${repo}: target branch not checked (${reason}); checks run on the current head`, () =>
        Promise.resolve(),
      );
    }
    if (conflicts.length === 0) {
      return null;
    }
    return moveOnConflict({
      ctx,
      runs: this.runs,
      events: this.events,
      rebase: this.rebase,
      halted: () => this.runStop.halted(run.key),
      limit: this.config.env.MAX_PIPELINE_RETURNS,
      from: 'checks',
      notes: conflicts.map((c) => `${c.repo}: does not merge into ${c.base}: ${c.files.join(', ')}`),
      outputs: [],
    });
  }
}
