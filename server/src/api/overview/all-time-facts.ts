import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import type { RunsView } from '../../contract/api';
import { backgroundWork } from '../../core/runtime/background-work';
import { FactsRepository } from '../../history/stats/facts.repository';
import { epicMs, medianMs, taskMs } from '../stats/units';
import type { AllTimeFacts } from './period/facts';

/** The keys of the runs of `view` that merged, in key order: the same set `FactsRepository.mergedKeys` reads. */
function mergedKeysOf(view: RunsView): string[] {
  return view.runs
    .filter((run) => run.outcome === 'merged')
    .map((run) => run.key)
    .sort();
}

/**
 * The all-time figures of the Overview, kept in memory: counted from the aggregate reads once when the server starts and
 * again whenever the runs that merged are not the runs they were counted for. A request reads none of them. The figures
 * only move when a run merges, because an open run is in none; so the set of merged runs in the run list, which the
 * list's own change feed keeps current, tells when to count again. A count that failed is tried again by the next
 * request. A count in flight ends before the module closes.
 */
@Injectable()
export class AllTimeFactsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AllTimeFactsService.name);
  private readonly work = backgroundWork.owner('AllTimeFactsService');
  private counted: { facts: AllTimeFacts; mergedKeys: string } | undefined;
  private tail: Promise<unknown> = Promise.resolve();
  private readonly listeners = new Set<() => void>();

  constructor(private readonly facts: FactsRepository) {}

  onModuleInit(): void {
    void this.count().catch((error: unknown) => {
      this.logger.warn(`the all-time figures could not be counted at start: ${String(error)}`);
    });
  }

  /** Resolves when the counts started so far have ended, work they start meanwhile included. */
  idle(): Promise<void> {
    return this.work.settled();
  }

  /** Ends the count in flight. */
  async onModuleDestroy(): Promise<void> {
    await this.work.settled();
  }

  /**
   * The figures for the runs of `view`; counted again first when a run merged, or left, since they were counted. When
   * that count fails the figures counted before are given, and the next request tries again.
   */
  async of(view: RunsView): Promise<AllTimeFacts> {
    const wanted = mergedKeysOf(view).join('\n');
    if (this.counted?.mergedKeys !== wanted) {
      try {
        await this.count(wanted);
      } catch (error) {
        if (this.counted === undefined) {
          throw error;
        }
        this.logger.warn(`the all-time figures could not be counted again: ${String(error)}`);
      }
    }
    return (this.counted as { facts: AllTimeFacts }).facts;
  }

  /**
   * The figures counted so far, at once: never waits for a count. When the runs that merged moved, a count starts on the
   * tail and the figures counted before are given (none before the first). A failed count is logged, and the next call
   * tries again.
   */
  current(view: RunsView): AllTimeFacts | undefined {
    const wanted = mergedKeysOf(view).join('\n');
    if (this.counted?.mergedKeys !== wanted) {
      this.count(wanted).catch((error: unknown) => {
        this.logger.warn(`the all-time figures could not be counted again: ${String(error)}`);
      });
    }
    return this.counted?.facts;
  }

  /** Calls `listener` after each count; the function it returns stops that. */
  onCounted(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** The median time of a task and of an epic merged: the units module's definitions over the runs' kept active time. */
  private async timesOf(): Promise<AllTimeFacts['times']> {
    const { tasks, epics } = await this.facts.timedUnits();
    return {
      taskMs: medianMs(tasks.map(({ id, activeMs }) => taskMs(id, () => activeMs))),
      epicMs: medianMs(epics.map(epicMs)),
    };
  }

  /** Counts from the aggregates, one count after another; none when the figures are already counted for `wanted` keys. */
  private count(wanted?: string): Promise<void> {
    const next = this.tail
      .catch(() => undefined)
      .then(async () => {
        if (wanted !== undefined && this.counted?.mergedKeys === wanted) {
          return;
        }
        const keys = (await this.facts.mergedKeys()).sort();
        // A count asked for a run list is kept under that list's keys, the ones the list is asked again with. The keys
        // the database holds can be ahead of the list; kept as they are, they never match it and each answer counts again.
        this.counted = {
          mergedKeys: wanted ?? keys.join('\n'),
          facts: {
            firstTry: await this.facts.firstTry(),
            epics: await this.facts.epics(),
            times: await this.timesOf(),
          },
        };
        for (const listener of this.listeners) {
          listener();
        }
      });
    this.tail = this.work.track(next);
    return next;
  }
}
