import { Injectable } from '@nestjs/common';
import { Clock } from '../../../core/clock';
import { median } from '../../../eta/median';
import { BacklogRepository } from '../../../history/backlog/backlog.repository';
import type { ChecksBaselineEntity } from '../../../history/checks-figures/checks-baseline.entity';
import { ChecksBaselineRepository } from '../../../history/checks-figures/checks-baseline.repository';
import { ChecksReportRepository } from '../../../history/checks-figures/checks-report.repository';
import { ChecksReportInputs } from '../../../history/checks-figures/report-inputs';
import { ChecksReportBuilder } from './report-builder';

type Backlog = Awaited<ReturnType<BacklogRepository['listBacklogs']>>[number];

/** The finished runs the slower trigger looks at, and the window of the report it sends. */
const SLOWER_RUNS = 20;
/** The report comes after this many finished runs while a repository has at most REPORT_EVERY_MANY; below it, none is sent. */
const REPORT_EVERY_FEW = 5;
/** The report comes after this many finished runs once a repository has more than this many. */
const REPORT_EVERY_MANY = 20;

type StoredReport = Awaited<ReturnType<ChecksReportRepository['latestBefore']>>;

/** What a pair's baseline keeps besides the newest run it looked at. */
type Figures = Pick<ChecksBaselineEntity, 'lowestMs' | 'sinceTask' | 'slowerKey'>;

/** A pair of a backlog and a repository with a run finished since its last look, and the newest finished run. */
type Looked = Awaited<ReturnType<ChecksReportInputs['newlyFinished']>>[number];

/** The figures a pair's baseline already keeps: the ones a pass that sends nothing and computes nothing leaves as they are. */
function keptFigures(baseline: ChecksBaselineEntity | null): Figures {
  return {
    lowestMs: baseline?.lowestMs ?? null,
    sinceTask: baseline?.sinceTask ?? null,
    slowerKey: baseline?.slowerKey ?? null,
  };
}

/**
 * Sends the checks report of each repository of each backlog to the planner, as one `checks-report` event.
 * Nothing is sent below 5 finished runs. From 5 on, while a repository has 20 or fewer, the report comes after every 5
 * finished runs, and after that after every 20, counted from the later of the last stored report and the last merged
 * tuning task, so a merge starts the count again. The slower trigger comes first: from 20 finished runs on, when the
 * median minutes of checks and CI over the last 20 are at least twice the lowest since the last tuning task merged,
 * once per slowdown. A pass sends at most one report per repository.
 * The key of each trigger names its event, so each fires once. A backlog that is paused and a repository whose tuning
 * task is not settled get nothing. It looks only at the pairs with a run finished since its last look, which
 * `newlyFinished` finds for every backlog at once, and saves the newest run it looked at.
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
  ) {}

  async run(backlogs: Backlog[]): Promise<void> {
    const pairs = backlogs
      .filter((backlog) => !backlog.paused)
      .flatMap((backlog) =>
        backlog.repositories.map((repository) => ({ backlogId: backlog.id as number, repository })),
      );
    for (const pair of await this.inputs.newlyFinished(pairs)) {
      await this.look(pair);
    }
  }

  /**
   * Looks at a pair once, and saves the newest run it looked at after every trigger and its event. A pair whose event
   * failed keeps its old run key, so the next pass looks at it again.
   */
  private async look({ backlogId, repository, runKey }: Looked): Promise<void> {
    const now = this.clock.iso();
    const baseline = await this.baselines.read(backlogId, repository);
    const figures = (await this.inputs.tuningOpen(backlogId, repository))
      ? keptFigures(baseline)
      : await this.report(backlogId, repository, baseline, now);
    await this.baselines.save({ backlogId, repository, ...figures, lastRunKey: runKey, updatedAt: now });
  }

  /** Sends the report a trigger asks for, and gives the figures the baseline keeps after it. */
  private async report(
    backlogId: number,
    repository: string,
    baseline: ChecksBaselineEntity | null,
    now: string,
  ): Promise<Figures> {
    const runs = await this.inputs.finishedRuns(repository, REPORT_EVERY_MANY + 1);
    if (runs.length < REPORT_EVERY_FEW) return keptFigures(baseline);
    const last = await this.reports.latestBefore(backlogId, repository, now);
    await this.recordMissing(backlogId, repository, last);
    const { sent, ...figures } = await this.slower(backlogId, repository, baseline, runs.slice(0, SLOWER_RUNS), now);
    if (sent) return figures;
    const since = await this.since(backlogId, repository, last?.createdAt, now);
    // The runs before the count's window say the step: the report due at 20 comes even when runs 20 and 21 finish between two passes.
    const before = (await this.inputs.finishedRuns(repository, since + REPORT_EVERY_MANY)).length - since;
    if (since >= (before < REPORT_EVERY_MANY ? REPORT_EVERY_FEW : REPORT_EVERY_MANY)) {
      await this.send(backlogId, repository, `checks-report:${repository}:runs:${runs[0].key}`);
    }
    return figures;
  }

  /** A pass that stored a report and failed before its event records the event again under the same key. */
  private async recordMissing(backlogId: number, repository: string, last: StoredReport): Promise<void> {
    if (!last || (await this.backlogs.hasEvent(backlogId, last.eventKey))) return;
    await this.backlogs.recordEvent(backlogId, last.eventKey, 'checks-report', { repository, report: last.eventKey });
  }

  /** The finished runs, up to REPORT_EVERY_MANY, after the later of the last report and the last merged tuning task. */
  private async since(
    backlogId: number,
    repository: string,
    reportedAt: string | undefined,
    now: string,
  ): Promise<number> {
    const after = await this.inputs.finishedRuns(repository, REPORT_EVERY_MANY, reportedAt);
    if ((await this.inputs.tuningMergedBetween(backlogId, repository, reportedAt ?? '', now)) === null) {
      return after.length;
    }
    let count = 0;
    for (const run of after) {
      if ((await this.inputs.tuningMergedBetween(backlogId, repository, run.doneAt, now)) !== null) break;
      count++;
    }
    return count;
  }

  /** Sends the slower report when it is due, and gives the figures the baseline keeps. */
  private async slower(
    backlogId: number,
    repository: string,
    baseline: ChecksBaselineEntity | null,
    runs: Awaited<ReturnType<ChecksReportInputs['finishedRuns']>>,
    now: string,
  ): Promise<Figures & { sent: boolean }> {
    if (runs.length < SLOWER_RUNS) return { ...keptFigures(baseline), sent: false };
    // lowest_ms is an integer column, and the median of an even count is a half.
    const typical = Math.round(median(runs.map((run) => run.checksMs + run.ciMs)) ?? 0);
    const merged = await this.inputs.tuningMergedBetween(backlogId, repository, '', now);
    const reset = merged !== (baseline?.sinceTask ?? null);
    const lowest = reset ? null : (baseline?.lowestMs ?? null);
    let slowerKey = reset ? null : (baseline?.slowerKey ?? null);
    let sent = false;
    if (lowest !== null && slowerKey === null && typical >= 2 * lowest) {
      slowerKey = `checks-report:${repository}:slower:${runs[0].key}`;
      await this.send(backlogId, repository, slowerKey);
      sent = true;
    }
    return { lowestMs: lowest === null ? typical : Math.min(lowest, typical), sinceTask: merged, slowerKey, sent };
  }

  private async send(backlogId: number, repository: string, key: string): Promise<void> {
    await this.builder.build(backlogId, repository, key);
    await this.backlogs.recordEvent(backlogId, key, 'checks-report', { repository, report: key });
  }
}
