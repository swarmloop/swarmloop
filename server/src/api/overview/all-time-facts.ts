import { Injectable } from '@nestjs/common';
import { FigureReads, type RunFiguresRow } from '../../history/kept-figures/figure-reads';
import { endedBy, medianMs } from '../stats/units';
import type { AllTimeFacts } from './period/facts';
import { mergedRunsOf, unitValuesOf } from './period/units';

/**
 * The all-time figures of the Overview: the kept totals of 'all' read when asked, and the runs' own rows, which the caller
 * hands in from the rows it already holds, for the priciest epic and the median times. Nothing is counted from rows or
 * kept in memory here, so a merge shows in the next answer.
 */
@Injectable()
export class AllTimeFactsService {
  constructor(private readonly reads: FigureReads) {}

  async of(runs: readonly RunFiguresRow[]): Promise<AllTimeFacts> {
    const [kept] = await this.reads.totals(['all']);
    const units = unitValuesOf(mergedRunsOf(runs, null));
    const epic = kept?.priciestEpicKey ? runs.find(({ key }) => key === kept.priciestEpicKey) : undefined;
    const merged = kept?.merged ?? 0;
    const epicCount = kept?.epicsMerged ?? 0;
    return {
      firstTry: { merged, firstTry: kept?.firstTry ?? 0 },
      epics: {
        epicCount,
        taskCount: merged,
        averageEpicUsd: epicCount === 0 ? 0 : (kept?.epicUsd ?? 0) / epicCount,
        averageTaskUsd: merged === 0 ? 0 : (kept?.mergedTaskUsd ?? 0) / merged,
        priciest: epic
          ? {
              key: epic.key,
              title: epic.title || epic.key,
              tasks: runs.filter((run) => run.parentRunId === epic.id && endedBy(run) !== 'skipped').length,
              createdAt: epic.createdAt,
              doneAt: epic.doneAt,
              returns: epic.returns + epic.subtasksReturns,
              usd: kept?.priciestEpicUsd ?? 0,
            }
          : null,
      },
      times: {
        taskMs: medianMs(units.tasks.map(({ workMs }) => workMs)),
        epicMs: medianMs(units.epics.map(({ epicMs }) => epicMs)),
      },
    };
  }
}
