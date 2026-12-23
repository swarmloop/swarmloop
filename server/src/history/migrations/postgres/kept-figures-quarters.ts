import type { PersonMoment } from '../../kept-figures/person-messages';
import {
  limitKey,
  NO_SPLIT,
  returnFigures,
  scopeOfRun,
  scopesOf,
  type QuarterSplit,
} from '../../kept-figures/figure-writes';
import type { FigureSums } from './kept-figures-sums';
import type { Page, PageRun } from './kept-figures-page';

/** The split of a run's figures: the backlog and milestone of its top-level run, and no step, agent or model. */
function splitOf(run: PageRun): QuarterSplit {
  return { ...NO_SPLIT, backlogId: run.backlogId, milestoneId: run.milestoneId };
}

/**
 * Adds the quarter figures of a page of runs, each in the quarter it counts in today: a visit and a ping when it
 * finished, a return when it was recorded, a merge when the run was done, and a run's end when it ended.
 * `activeMs` is what each visit added to its run's active time.
 */
export function addRunQuarters(sums: FigureSums, page: Page, activeMs: ReadonlyMap<number, number>): void {
  const runs = new Map(page.runs.map((run) => [run.id, run]));
  for (const step of page.steps) {
    const run = runs.get(step.runId) as PageRun;
    sums.addQuarter(
      step.finishedAt,
      { ...splitOf(run), step: step.step, runtime: step.runtime, model: step.model, effort: step.effort },
      {
        usd: step.usd,
        tokensIn: step.tokensIn,
        tokensOut: step.tokensOut,
        agentMs: step.durationMs,
        visits: 1,
        activeMs: activeMs.get(step.id) ?? 0,
        limits: { [limitKey(step.status, step.killReason)]: 1 },
      },
    );
  }
  for (const ping of page.pings) {
    const run = runs.get(ping.runId) as PageRun;
    const split = { ...splitOf(run), step: ping.step, runtime: ping.runtime, model: ping.model, effort: ping.effort };
    sums.addQuarter(ping.at, split, { usd: ping.usd, tokensIn: ping.tokensIn, tokensOut: ping.tokensOut });
  }
  for (const loop of page.returns) {
    sums.addQuarter(loop.createdAt, splitOf(runs.get(loop.runId) as PageRun), returnFigures(loop));
  }
  for (const run of page.runs.filter((each) => each.parentRunId === null && each.planned === 0)) {
    addEnding(sums, run);
  }
}

/** A counted top-level run's merge, at its done time, and its end, at the time it ended. */
function addEnding(sums: FigureSums, run: PageRun): void {
  const split = splitOf(run);
  if (run.merged && run.doneAt) sums.addQuarter(run.doneAt, split, { merged: 1 });
  const endedAt = run.endedAt ?? run.doneAt ?? run.updatedAt;
  const failed = run.status === 'failed' ? 1 : 0;
  const firstTry = run.status === 'done' && run.familyReturns === 0 ? 1 : 0;
  const caughtAndFixed = run.merged ? run.familyReturns : 0;
  if (run.closed + failed + firstTry + caughtAndFixed > 0) {
    sums.addQuarter(endedAt, split, { closed: run.closed, failed, firstTry, caughtAndFixed });
  }
}

/** Adds a person's message to its quarter and to the totals of its scopes: those of its run, or of its backlog. */
export function addPersonMoment(sums: FigureSums, moment: PersonMoment, runs: ReadonlyMap<number, PageRun>): void {
  if ('backlogId' in moment) {
    sums.addQuarter(moment.at, { ...NO_SPLIT, backlogId: moment.backlogId }, { personMessages: 1 });
    sums.addTotals(scopesOf(moment.backlogId, null), { personMessages: 1 });
    return;
  }
  const run = runs.get(moment.runId) as PageRun;
  sums.addQuarter(moment.at, splitOf(run), { personMessages: 1 });
  sums.addTotals(scopeOfRun(run.backlogId, run.milestoneId).scopes, { personMessages: 1 });
}
