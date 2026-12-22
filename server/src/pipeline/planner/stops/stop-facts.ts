import { join } from 'node:path';
import { Injectable } from '@nestjs/common';
import { AppConfig } from '../../../config/env/env';
import type { RunEntity } from '../../../history/entities';
import { DocumentRepository } from '../../../history/documents/document.repository';
import { root } from '../../../history/files/run-paths';
import { storedState } from '../../../history/run-state';
import { headsOf } from '../../../steps/shared/visits/visit-input';
import { RunFacts } from '../../backlog/planner/facts/run-facts';
import { LOG_LINES, tail } from '../../backlog/planner/facts/log-tail';

/** The key of the stop a run's visit writes: one per visit, so a visit's stop is written once and only its latest one acts. */
export function stopKeyOf(runKey: string, visit: number | undefined): string {
  return `stop:${runKey}:${visit ?? 'none'}`;
}

/** The facts of a run that ended and that its planner is told: the run, its step, its reason, the end of its log and the heads of its worktrees. */
export interface StopFactsOf {
  endRun: string;
  endStep: string;
  endCode: string;
  endReason: string;
  /** The end of the failed step's log, with how many lines are left out and where the whole is; empty when the step left no text. */
  endLog: string;
  /** One `repository=commit` line for each work tree of the run. */
  endHeads: string;
}

@Injectable()
export class StopFacts {
  constructor(
    private readonly documents: DocumentRepository,
    private readonly config: AppConfig,
    private readonly runFacts: RunFacts,
  ) {}

  async of(run: RunEntity): Promise<StopFactsOf> {
    const { reason } = storedState(run);
    const worktrees = join(root(this.config), 'worktrees', run.key);
    // A run with no work trees yet has no heads; that is an end with no tree, not a failure of the tick.
    const heads = await headsOf({ documents: this.documents, worktrees }, run).then(
      (found) => found.heads,
      () => [],
    );
    return {
      endRun: run.key,
      endStep: run.currentStep,
      endCode: reason?.code ?? '',
      endReason: reason?.message ?? '',
      endLog: await this.endLog(run),
      endHeads: heads
        .map(({ repo, commit }) => `${repo}=${commit}`)
        .sort()
        .join('\n'),
    };
  }

  /** The end of the run's failed step's log: its error, then each failed check command and each failed CI job, cut to its last lines. Empty when the step left no text. */
  private async endLog(run: RunEntity): Promise<string> {
    const texts = await this.runFacts.of(run.key);
    if (!texts) return '';
    const blocks = [texts.error ?? '', ...[...texts.checks, ...texts.ci].map(({ label, text }) => `${label}\n${text}`)];
    const text = blocks.filter(Boolean).join('\n\n');
    return text ? tail(text, LOG_LINES, `on the run page /runs/${run.key}/${run.currentStep}`) : '';
  }
}
