import { Injectable } from '@nestjs/common';
import { Clock } from '../../../core/clock';
import type { ChecksReportEntity } from '../../../history/checks-figures/checks-report.entity';
import { ChecksReportRepository } from '../../../history/checks-figures/checks-report.repository';
import { ChecksReportInputs, type FinishedReportRun } from '../../../history/checks-figures/report-inputs';
import { checksReport } from './report-figures';
import type { ChecksReport, ReportFigures } from './report-figures';

/** The figures of a stored report, without the report before it and the task between. */
function figuresOf(report: ChecksReport): ReportFigures {
  const { repository, runs, checksMedianMs, ciMedianMs, checks, jobs, lastJob, costliestCheck } = report;
  return { repository, runs, checksMedianMs, ciMedianMs, checks, jobs, lastJob, costliestCheck };
}

/** What the pass that asks for a report already holds, so the builder reads none of it again. */
export interface HeldFigures {
  /** The finished runs the report covers: the new runs a count report was counted by, or the last 20 for the slower one. */
  runs: FinishedReportRun[];
  /** The report stored before this one, or null for the first. */
  before: ChecksReportEntity | null;
  /** The tuning task merged between the report before and now, or null. */
  tuningBetween: string | null;
  /** When the newest merged tuning task started, or null: the flaky tests recorded after it are the report's. */
  flakySince: string | null;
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

  async build(backlogId: number, repository: string, eventKey: string, held: HeldFigures): Promise<ChecksReport> {
    const stored = await this.reports.byKey(backlogId, eventKey);
    if (stored) {
      return JSON.parse(stored.report) as ChecksReport;
    }
    const [rows, recorded] = await Promise.all([
      this.inputs.rowsOf(held.runs, repository),
      this.inputs.flakySince(repository, held.flakySince),
    ]);
    const previous = held.before ? figuresOf(JSON.parse(held.before.report) as ChecksReport) : null;
    const report = checksReport({ repository, runs: held.runs, rows, recorded }, previous, held.tuningBetween);
    const kept = await this.reports.store({
      backlogId,
      repository,
      eventKey,
      report: JSON.stringify(report),
      createdAt: this.clock.iso(),
    });
    return kept ? report : await this.storedOf(backlogId, eventKey, report);
  }

  /** The report another call stored first for the key. */
  private async storedOf(backlogId: number, eventKey: string, computed: ChecksReport): Promise<ChecksReport> {
    const stored = await this.reports.byKey(backlogId, eventKey);
    return stored ? (JSON.parse(stored.report) as ChecksReport) : computed;
  }
}
