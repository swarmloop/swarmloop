import { Injectable } from '@nestjs/common';
import { settled } from '../../../contract/steps/subtask';
import { Clock } from '../../../core/clock';
import { median } from '../../../eta/median';
import { BacklogRepository } from '../../../history/backlog/backlog.repository';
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

/**
 * Sends the checks report of each repository of each backlog to the planner, as one `checks-report` event.
 * Nothing is sent below 5 finished runs. From 5 on, while a repository has 20 or fewer, the report comes after every 5
 * finished runs, and after that after every 20, counted from the later of the last stored report and the last merged
 * tuning task, so a merge starts the count again. The slower trigger comes first: from 20 finished runs on, when the
 * median minutes of checks and CI over the last 20 are at least twice the lowest since the last tuning task merged,
 * once per slowdown. A pass sends at most one report per repository.
 * The key of each trigger names its event, so each fires once. A backlog that is paused and a repository whose tuning
 * task is not settled get nothing.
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
    for (const backlog of backlogs) {
      if (backlog.paused) continue;
      const id = backlog.id as number;
      const tasks = await this.backlogs.tasks(id);
      for (const repository of backlog.repositories) {
        if (tasks.some((task) => task.tunesChecks === repository && !settled(task))) continue;
        await this.report(id, repository);
      }
    }
  }

  private async report(backlogId: number, repository: string): Promise<void> {
    const now = this.clock.iso();
    const runs = await this.inputs.finishedRuns(repository, REPORT_EVERY_MANY + 1);
    if (runs.length < REPORT_EVERY_FEW) return;
    const last = await this.reports.latestBefore(backlogId, repository, now);
    await this.recordMissing(backlogId, repository, last);
    if (await this.slower(backlogId, repository, runs.slice(0, SLOWER_RUNS), now)) return;
    const step = runs.length > REPORT_EVERY_MANY ? REPORT_EVERY_MANY : REPORT_EVERY_FEW;
    if ((await this.since(backlogId, repository, step, last?.createdAt, now)) >= step) {
      await this.send(backlogId, repository, `checks-report:${repository}:runs:${runs[0].key}`);
    }
  }

  /** A pass that stored a report and failed before its event records the event again under the same key. */
  private async recordMissing(backlogId: number, repository: string, last: StoredReport): Promise<void> {
    if (!last || (await this.backlogs.hasEvent(backlogId, last.eventKey))) return;
    await this.backlogs.recordEvent(backlogId, last.eventKey, 'checks-report', { repository, report: last.eventKey });
  }

  /** The finished runs, up to `step`, after the later of the last report and the last merged tuning task. */
  private async since(
    backlogId: number,
    repository: string,
    step: number,
    reportedAt: string | undefined,
    now: string,
  ): Promise<number> {
    const after = await this.inputs.finishedRuns(repository, step, reportedAt);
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

  /** True when it sent the slower report. */
  private async slower(
    backlogId: number,
    repository: string,
    runs: Awaited<ReturnType<ChecksReportInputs['finishedRuns']>>,
    now: string,
  ): Promise<boolean> {
    if (runs.length < SLOWER_RUNS) return false;
    const baseline = await this.baselines.read(backlogId, repository);
    const newest = runs[0].key;
    if (newest === baseline?.lastRunKey) return false;
    // lowest_ms is an integer column, and the median of an even count is a half.
    const typical = Math.round(median(runs.map((run) => run.checksMs + run.ciMs)) ?? 0);
    const merged = await this.inputs.tuningMergedBetween(backlogId, repository, '', now);
    const reset = merged !== (baseline?.sinceTask ?? null);
    const lowest = reset ? null : (baseline?.lowestMs ?? null);
    let slowerKey = reset ? null : (baseline?.slowerKey ?? null);
    let sent = false;
    if (lowest !== null && slowerKey === null && typical >= 2 * lowest) {
      slowerKey = `checks-report:${repository}:slower:${newest}`;
      await this.send(backlogId, repository, slowerKey);
      sent = true;
    }
    // The event is recorded before the baseline, so a tick that fails tries again under the same key.
    await this.baselines.save({
      backlogId,
      repository,
      lowestMs: lowest === null ? typical : Math.min(lowest, typical),
      sinceTask: merged,
      lastRunKey: newest,
      slowerKey,
      updatedAt: now,
    });
    return sent;
  }

  private async send(backlogId: number, repository: string, key: string): Promise<void> {
    await this.builder.build(backlogId, repository, key);
    await this.backlogs.recordEvent(backlogId, key, 'checks-report', { repository, report: key });
  }
}
