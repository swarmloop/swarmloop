import { Injectable } from '@nestjs/common';
import { Clock } from '../../../core/clock';
import { note } from '../../../core/runtime/operation';
import { median } from '../../../eta/median';
import { BacklogRepository } from '../../../history/backlog/backlog.repository';
import { DocumentRepository } from '../../../history/documents/document.repository';
import type { ChecksBaselineEntity } from '../../../history/checks-figures/checks-baseline.entity';
import { ChecksBaselineRepository } from '../../../history/checks-figures/checks-baseline.repository';
import { ChecksReportRepository } from '../../../history/checks-figures/checks-report.repository';
import {
  ChecksReportInputs,
  type FinishedReportRun,
  type PendingRun,
} from '../../../history/checks-figures/report-inputs';
import { publishesRepository, storedDeliveries } from '../../merges/run-delivery';
import { ChecksReportBuilder, type HeldFigures } from './report-builder';

type Backlog = Awaited<ReturnType<BacklogRepository['listBacklogs']>>[number];

/** The finished runs the slower trigger looks at, and the window of the report it sends. */
const SLOWER_RUNS = 20;
/** The report comes after this many finished runs while a repository has at most REPORT_EVERY_MANY; below it, none is sent. */
const REPORT_EVERY_FEW = 5;
/** The report comes after this many finished runs once a repository has more than this many. */
const REPORT_EVERY_MANY = 20;
/** The report also comes once this long has passed since the later of the last report and the last tuning merge, from REPORT_EVERY_FEW new runs. */
const REPORT_AFTER_MS = 24 * 60 * 60 * 1000;
/** The finished runs one look reads: a full window, and as many before it to tell which step the count is at. */
const HELD_RUNS = 2 * REPORT_EVERY_MANY;

type StoredReport = Awaited<ReturnType<ChecksReportRepository['latestBefore']>>;

/** What a pair's baseline keeps besides the newest run it looked at. */
type Figures = Pick<ChecksBaselineEntity, 'lowestMs' | 'sinceTask' | 'slowerKey'>;

/** A pair of a backlog and a repository with a finished run it publishes that the pass has not looked at, and the newest such run. */
interface Looked {
  backlogId: number;
  repository: string;
  runKey: string;
  doneAt: string;
}

/** The delivery lists of runs by run id, as `storedDeliveries` reads them: null is a run made before the list existed. */
type Deliveries = Awaited<ReturnType<typeof storedDeliveries>>;

/** The newest run of each pair. */
function newestPerPair(runs: Looked[]): Looked[] {
  const newest = new Map<string, Looked>();
  for (const run of runs) {
    const key = `${run.backlogId}\n${run.repository}`;
    const held = newest.get(key);
    if (!held || held.doneAt < run.doneAt) newest.set(key, run);
  }
  return [...newest.values()];
}

/** The figures a pair's baseline already keeps: the ones a pass that sends nothing and computes nothing leaves as they are. */
function keptFigures(baseline: ChecksBaselineEntity | null): Figures {
  return {
    lowestMs: baseline?.lowestMs ?? null,
    sinceTask: baseline?.sinceTask ?? null,
    slowerKey: baseline?.slowerKey ?? null,
  };
}

/**
 * How many of the finished runs, newest first, came after the later of the last report and the last merged tuning task,
 * up to REPORT_EVERY_MANY: a merge starts the count again, and the run done with it is the first of the new count.
 */
function countedSince(runs: FinishedReportRun[], reportedAt: string | undefined, mergedAt: string | undefined): number {
  const counted = runs.filter((run) => run.doneAt > (reportedAt ?? '') && run.doneAt >= (mergedAt ?? ''));
  return Math.min(counted.length, REPORT_EVERY_MANY);
}

/** The later of the times given, or null when none is: the reference the 24 hours of a count report are counted from. */
function laterOf(...times: Array<string | undefined>): string | null {
  const present = times.filter((time): time is string => time !== undefined);
  return present.length === 0 ? null : present.reduce((later, time) => (time > later ? time : later));
}

/**
 * Whether a count report is due: 20 new runs, or from 5 when the repository has 20 or fewer before the count, or when a
 * day has passed since the reference and 5 new runs did.
 */
function countDue(since: number, few: boolean, dayPassed: boolean): boolean {
  if (since >= REPORT_EVERY_MANY) return true;
  return since >= REPORT_EVERY_FEW && (few || dayPassed);
}

/**
 * Sends the checks report of each repository of each backlog to the planner, as one `checks-report` event.
 * Nothing is sent below 5 finished runs. From 5 on, while a repository has 20 or fewer, the report comes after every 5
 * finished runs; after that it comes when 20 new runs finished, or when 24 hours passed and 5 new runs did. The new runs
 * and the 24 hours are counted from the later of the last stored report and the last merged tuning task, so a merge
 * starts the count again. A count report covers exactly the new runs it was counted by, at most 20. The slower trigger
 * comes first: from 20 finished runs on, when the median minutes of checks and CI over the last 20 are at least twice
 * the lowest since the last tuning task merged, once per slowdown, and that report covers the last 20. A pass sends at
 * most one report per repository.
 * The key of each trigger names its event, so each fires once. A backlog that is paused and a repository whose tuning
 * task is not settled get nothing. A run that finishes is put on a list in the write that records its end; the pass
 * looks only at the pairs with a run on that list that publishes the repository, which `newlyFinished` finds for every
 * backlog at once, saves the newest run it looked at, and takes what it handled off the list.
 * A look reads the pair's newest 100 finished runs and holds the newest 40 of them that publish the repository, to count
 * from: a count report covers only the new runs it was counted by, at most 20, and the slower report the last 20.
 */
@Injectable()
export class ChecksReportPass {
  constructor(
    private readonly backlogs: BacklogRepository,
    private readonly inputs: ChecksReportInputs,
    private readonly reports: ChecksReportRepository,
    private readonly baselines: ChecksBaselineRepository,
    private readonly builder: ChecksReportBuilder,
    private readonly clock: Clock,
    private readonly documents: DocumentRepository,
  ) {}

  async run(backlogs: Backlog[]): Promise<void> {
    const pairs = backlogs
      .filter((backlog) => !backlog.paused)
      .flatMap((backlog) =>
        backlog.repositories.map((repository) => ({ backlogId: backlog.id as number, repository })),
      );
    const pending = await this.inputs.newlyFinished(pairs);
    if (pending.length === 0) return;
    const { looked, lists } = await this.publishedPairs(pending);
    for (const pair of looked) {
      await this.look(pair, lists);
    }
    // After every pair is saved: a pass that failed on a pair leaves the list as it was, so the next one sees it again.
    await this.baselines.dropPending([...new Set(pending.map((run) => run.runId))]);
  }

  /**
   * The pairs with a pending run that publishes the repository, each with its newest such run, and the delivery lists
   * read for them. A run of no pair is no pair.
   */
  private async publishedPairs(pending: PendingRun[]): Promise<{ looked: Looked[]; lists: Deliveries }> {
    const matched = pending.flatMap(({ backlogId, repository, ...run }) =>
      backlogId === null || repository === null ? [] : [{ ...run, backlogId, repository }],
    );
    const lists = await storedDeliveries(this.documents, [...new Set(matched.map((run) => run.runId))]);
    const published = matched.filter((run) => publishesRepository(lists.get(run.runId) ?? null, run.repository));
    return { looked: newestPerPair(published), lists };
  }

  /**
   * The newest runs of the repository that publish it, up to HELD_RUNS, among the pair's newest finished runs: one read
   * of those, and one of the delivery lists `held` does not have, however many finished runs the pair has.
   */
  private async publishedRuns(backlogId: number, repository: string, held: Deliveries): Promise<FinishedReportRun[]> {
    const finished = await this.inputs.finishedRuns(backlogId, repository);
    const missing = finished.filter((run) => !held.has(run.id)).map((run) => run.id);
    const lists = new Map([...held, ...(await storedDeliveries(this.documents, missing))]);
    return finished.filter((run) => publishesRepository(lists.get(run.id) ?? null, repository)).slice(0, HELD_RUNS);
  }

  /**
   * Looks at a pair once, and saves the newest run it looked at after every trigger and its event. A pair whose event
   * failed keeps its old run key, so the next pass looks at it again.
   */
  private async look({ backlogId, repository, runKey }: Looked, held: Deliveries): Promise<void> {
    note('looked', `${backlogId} ${repository}`);
    const now = this.clock.iso();
    const baseline = await this.baselines.read(backlogId, repository);
    const figures = (await this.inputs.tuningOpen(backlogId, repository))
      ? keptFigures(baseline)
      : await this.report(backlogId, repository, baseline, now, held);
    await this.baselines.save({ backlogId, repository, ...figures, lastRunKey: runKey, updatedAt: now });
  }

  /** Sends the report a trigger asks for, and gives the figures the baseline keeps after it. */
  private async report(
    backlogId: number,
    repository: string,
    baseline: ChecksBaselineEntity | null,
    now: string,
    deliveries: Deliveries,
  ): Promise<Figures> {
    const runs = await this.publishedRuns(backlogId, repository, deliveries);
    if (runs.length < REPORT_EVERY_FEW) return keptFigures(baseline);
    const last = await this.reports.latestBefore(backlogId, repository, now);
    await this.recordMissing(backlogId, repository, last);
    const merge = await this.inputs.lastTuningMerge(backlogId, repository);
    const held: HeldFigures = {
      runs: runs.slice(0, REPORT_EVERY_MANY),
      before: last,
      tuningBetween: merge && last && merge.doneAt > last.createdAt ? merge.taskId : null,
      flakySince: merge?.startedAt ?? null,
    };
    const { sent, ...figures } = await this.slower(backlogId, repository, baseline, held, merge?.taskId ?? null);
    if (sent) return figures;
    const since = countedSince(runs, last?.createdAt, merge?.doneAt);
    const reference = laterOf(last?.createdAt, merge?.doneAt);
    const dayPassed = reference !== null && Date.parse(now) - Date.parse(reference) >= REPORT_AFTER_MS;
    // The runs before the count's window say the step: the report due at 20 comes even when runs 20 and 21 finish between two passes.
    if (countDue(since, runs.length - since < REPORT_EVERY_MANY, dayPassed)) {
      const counted = { ...held, runs: runs.slice(0, since) };
      await this.send(backlogId, repository, `checks-report:${repository}:runs:${runs[0].key}`, counted);
    }
    return figures;
  }

  /** A pass that stored a report and failed before its event records the event again under the same key. */
  private async recordMissing(backlogId: number, repository: string, last: StoredReport): Promise<void> {
    if (!last || (await this.backlogs.hasEvent(backlogId, last.eventKey))) return;
    await this.backlogs.recordEvent(backlogId, last.eventKey, 'checks-report', { repository, report: last.eventKey });
  }

  /** Sends the slower report when it is due, and gives the figures the baseline keeps. */
  private async slower(
    backlogId: number,
    repository: string,
    baseline: ChecksBaselineEntity | null,
    held: HeldFigures,
    merged: string | null,
  ): Promise<Figures & { sent: boolean }> {
    const { runs } = held;
    if (runs.length < SLOWER_RUNS) return { ...keptFigures(baseline), sent: false };
    // lowest_ms is an integer column, and the median of an even count is a half.
    const typical = Math.round(median(runs.map((run) => run.checksMs + run.ciMs)) ?? 0);
    const reset = merged !== (baseline?.sinceTask ?? null);
    const lowest = reset ? null : (baseline?.lowestMs ?? null);
    let slowerKey = reset ? null : (baseline?.slowerKey ?? null);
    let sent = false;
    if (lowest !== null && slowerKey === null && typical >= 2 * lowest) {
      slowerKey = `checks-report:${repository}:slower:${runs[0].key}`;
      await this.send(backlogId, repository, slowerKey, held);
      sent = true;
    }
    return { lowestMs: lowest === null ? typical : Math.min(lowest, typical), sinceTask: merged, slowerKey, sent };
  }

  private async send(backlogId: number, repository: string, key: string, held: HeldFigures): Promise<void> {
    note('reported', key);
    await this.builder.build(backlogId, repository, key, held);
    await this.backlogs.recordEvent(backlogId, key, 'checks-report', { repository, report: key });
  }
}
