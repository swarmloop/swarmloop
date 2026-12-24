import { join } from 'node:path';
import { Injectable } from '@nestjs/common';
import { AppConfig } from '../../../config/env/env';
import type { RunEntity } from '../../../history/entities';
import { DocumentRepository } from '../../../history/documents/document.repository';
import { root } from '../../../history/files/run-paths';
import { storedState, type StoredRow } from '../../../history/run-state';
import { headsOf } from '../../../steps/shared/visits/visit-input';
import { RunFacts } from '../../backlog/planner/facts/run-facts';
import { LOG_LINES, tail } from '../../backlog/planner/facts/log-tail';

/**
 * The stamp of the event a run's stop is for: the `since` of the wait the run is in or of the Stop that stopped it, or the
 * end time of a failed run, and `none` when the run has none. Each wait, Stop and end is stamped once when the run enters
 * it, so a repeated write of the same event keeps the stamp.
 */
export function stopEventOf(run: StoredRow & Pick<RunEntity, 'endedAt'>): string {
  const { state, reason } = storedState(run);
  const since = state === 'waiting' || state === 'stopped' ? reason?.since : undefined;
  return since ?? run.endedAt ?? 'none';
}

/** The key of the stop of one event of a run: one stop per wait the run entered or end it reached, written once. */
export function stopKeyOf(runKey: string, event: string): string {
  return `stop:${runKey}:${event}`;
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

/** The columns of a run its stop facts read. */
type StopFactsRun = StoredRow & Pick<RunEntity, 'key' | 'currentStep' | 'targetPath'>;

@Injectable()
export class StopFacts {
  constructor(
    private readonly documents: DocumentRepository,
    private readonly config: AppConfig,
    private readonly runFacts: RunFacts,
  ) {}

  async of(run: StopFactsRun): Promise<StopFactsOf> {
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
  private async endLog(run: Pick<RunEntity, 'key' | 'currentStep'>): Promise<string> {
    const texts = await this.runFacts.of(run.key);
    if (!texts) return '';
    const blocks = [texts.error ?? '', ...[...texts.checks, ...texts.ci].map(({ label, text }) => `${label}\n${text}`)];
    const text = blocks.filter(Boolean).join('\n\n');
    return text ? tail(text, LOG_LINES, `on the run page /runs/${run.key}/${run.currentStep}`) : '';
  }
}
