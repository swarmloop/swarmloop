import { Injectable } from '@nestjs/common';
import { Clock } from '../../../core/clock';
import { ChecksReportInputs } from '../../../history/checks-figures/report-inputs';
import { ChecksReportRepository } from '../../../history/checks-figures/checks-report.repository';
import { checksReport } from './report-figures';
import type { ChecksReport, ReportFigures } from './report-figures';

/** The most finished runs a report is computed over: the last 20, or all of them while there are fewer. */
const REPORT_RUNS = 20;

/** The figures of a stored report, without the report before it and the task between. */
function figuresOf(report: ChecksReport): ReportFigures {
  const { repository, runs, checksMedianMs, ciMedianMs, checks, jobs, lastJob, costliestCheck } = report;
  return { repository, runs, checksMedianMs, ciMedianMs, checks, jobs, lastJob, costliestCheck };
}

/**
 * The checks report of a repository of a backlog, computed once for the key of the event that asks for it, stored with
 * it, and read back for the same key. It never computes on a read.
 */
@Injectable()
export class ChecksReportBuilder {
  constructor(
    private readonly inputs: ChecksReportInputs,
    private readonly reports: ChecksReportRepository,
    private readonly clock: Clock,
  ) {}

  async build(backlogId: number, repository: string, eventKey: string): Promise<ChecksReport> {
    const stored = await this.reports.byKey(backlogId, eventKey);
    if (stored) {
      return JSON.parse(stored.report) as ChecksReport;
    }
    const now = this.clock.iso();
    const runs = await this.inputs.finishedRuns(repository, REPORT_RUNS);
    const rows = await this.inputs.rowsOf(runs, repository);
    const before = await this.reports.latestBefore(backlogId, repository, now);
    const tuningBetween = before
      ? await this.inputs.tuningMergedBetween(backlogId, repository, before.createdAt, now)
      : null;
    const previous = before ? figuresOf(JSON.parse(before.report) as ChecksReport) : null;
    const report = checksReport({ repository, runs, rows }, previous, tuningBetween);
    const kept = await this.reports.store({
      backlogId,
      repository,
      eventKey,
      report: JSON.stringify(report),
      createdAt: now,
    });
    return kept ? report : await this.storedOf(backlogId, eventKey, report);
  }

  /** The report another call stored first for the key. */
  private async storedOf(backlogId: number, eventKey: string, computed: ChecksReport): Promise<ChecksReport> {
    const stored = await this.reports.byKey(backlogId, eventKey);
    return stored ? (JSON.parse(stored.report) as ChecksReport) : computed;
  }
}
