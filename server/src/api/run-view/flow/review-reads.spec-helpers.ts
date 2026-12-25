import type { StepEventLog } from '../../../history/documents/step-event.log';
import type { FlowReads } from './review-launch';

/** What a reviewer of one attempt has stored: its call row, its launch, the end of its process and what its agent said (the log size only). */
export interface StoredReviewer {
  called?: boolean;
  launched?: boolean;
  ended?: boolean;
  said?: string[];
}

/** The stored events and call rows the chips read, held in memory and set by `store(step, attempt, ...)`. */
export class StoredReviews implements FlowReads {
  private readonly held = new Map<string, StoredReviewer>();

  store(step: string, attempt: string, reviewer: StoredReviewer): this {
    this.held.set(`${step}/${attempt}`, reviewer);
    return this;
  }

  private of(step: string, attempt: string): StoredReviewer {
    return this.held.get(`${step}/${attempt}`) ?? {};
  }

  readonly events: FlowReads['events'] & Pick<StepEventLog, 'agentText' | 'agentTextsOf'> = {
    launchState: async (_run, step, attempt) => {
      const stored = this.of(step, attempt);
      return stored.ended ? 'ended' : stored.launched ? 'launched' : 'none';
    },
    launchedSteps: async (_run, steps, attempts) =>
      new Set(
        steps.filter((step) =>
          attempts.some((attempt) => {
            const stored = this.of(step, attempt);
            return stored.launched || stored.ended;
          }),
        ),
      ),
    agentText: async (_run, step, attempt) => this.of(step, attempt).said ?? [],
    agentTextsOf: async (_run, step, attempts) =>
      new Map(
        attempts.flatMap((attempt) =>
          (this.of(step, attempt).said ?? []).length > 0 ? [[attempt, this.of(step, attempt).said ?? []]] : [],
        ),
      ),
  };

  readonly calls: FlowReads['calls'] = {
    rowsOfAttemptStep: async (attempt, step) => (this.of(step, attempt).called ? [{ id: 1 } as never] : []),
  };
}

/** Reads that store nothing, for a run whose chips need no reviewer. */
export const NO_REVIEWS = new StoredReviews();
