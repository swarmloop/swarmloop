import { Injectable, Logger } from '@nestjs/common';
import { AppConfig } from '../../../config/env/env';
import { redact } from '../../../config/env/redact';
import { Clock } from '../../../core/clock';
import { CI_LAST_JOB_FILE, COSTLIEST_CHECK_FILE, flakyLogFile } from '../../../core/files/brief-folders';
import { readCheckOutput } from '../../../core/output/check-output';
import { note } from '../../../core/runtime/operation';
import { ChecksReportRepository } from '../../../history/checks-figures/checks-report.repository';
import { ChecksReportInputs } from '../../../history/checks-figures/report-inputs';
import { AttachmentStore } from '../../../history/files/attachment-store';
import { root } from '../../../history/files/run-paths';
import { FlakyTestRepository } from '../../../history/stats/flaky-test.repository';
import { RepositoryHost } from '../../../steps/shared/git-work/repository-host';
import { flakyLines } from './flaky-list';
import type { ChecksReport } from './report-figures';

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : 'the read failed';
}

/**
 * The run of a task that tunes the checks reads the whole log of the CI job that ends last and the whole output of the
 * check that costs most, as files of its own under /work/brief/attachments, as the run that fixes main reads main's
 * failed job. Those two come from the newest stored report of the repository. The newest failed log of each flaky test
 * recorded since the last merged tuning task started comes from the records themselves, so a test recorded while the task
 * waited is read too, and also when no report is stored. A read that fails, of the report or of a file, or finds nothing
 * gives no file and never holds the start.
 */
@Injectable()
export class TuningLogs {
  private readonly logger = new Logger(TuningLogs.name);

  constructor(
    private readonly reports: ChecksReportRepository,
    private readonly flaky: FlakyTestRepository,
    private readonly host: RepositoryHost,
    private readonly files: AttachmentStore,
    private readonly config: AppConfig,
    private readonly clock: Clock,
    private readonly inputs: ChecksReportInputs,
  ) {}

  async write(runKey: string, backlogId: number, repository: string, owner: string): Promise<void> {
    const report = await this.latestReport(runKey, backlogId, repository);
    if (report) {
      await this.writeLastJob(runKey, report, repository, owner);
      await this.writeCostliestCheck(runKey, report);
    }
    await this.writeFlakyLogs(runKey, backlogId, repository);
  }

  private async latestReport(runKey: string, backlogId: number, repository: string): Promise<ChecksReport | null> {
    try {
      const stored = await this.reports.latestBefore(backlogId, repository, this.clock.iso());
      return stored ? (JSON.parse(stored.report) as ChecksReport) : null;
    } catch (error) {
      this.logger.warn(
        `${runKey} starts without the log of the CI job that ends last and the output of the check that costs most: ${reasonOf(error)}`,
      );
      return null;
    }
  }

  private async writeLastJob(runKey: string, report: ChecksReport, repository: string, owner: string): Promise<void> {
    const { lastJob } = report;
    if (!lastJob) return;
    try {
      const trace = await this.host.readJobLog(repository, owner, lastJob.project, lastJob.jobId);
      await this.files.write(runKey, CI_LAST_JOB_FILE, redact(trace));
    } catch (error) {
      this.logger.warn(`${runKey} starts without the log of the CI job that ends last: ${reasonOf(error)}`);
    }
  }

  private async writeCostliestCheck(runKey: string, report: ChecksReport): Promise<void> {
    const { costliestCheck } = report;
    if (!costliestCheck) return;
    try {
      const output = await readCheckOutput(
        root(this.config),
        costliestCheck.runKey,
        'checks',
        costliestCheck.attemptId,
        costliestCheck.commandIndex,
      );
      if (output === null) {
        this.logger.warn(`${runKey} starts without the output of the check that costs most: no output was kept`);
        return;
      }
      await this.files.write(runKey, COSTLIEST_CHECK_FILE, redact(output));
    } catch (error) {
      this.logger.warn(`${runKey} starts without the output of the check that costs most: ${reasonOf(error)}`);
    }
  }

  /** The newest failed log of each flaky test recorded since the last merged tuning task started, read from the records. */
  private async writeFlakyLogs(runKey: string, backlogId: number, repository: string): Promise<void> {
    note('tuned', runKey);
    try {
      const merge = await this.inputs.lastTuningMerge(backlogId, repository);
      const listed = flakyLines(await this.inputs.flakySince(repository, merge?.startedAt ?? null));
      if (listed.length === 0) return;
      for (const { id, test, failedLog } of await this.flaky.failedLogs(listed.map((line) => line.newestId))) {
        await this.files.write(runKey, flakyLogFile(test, id), redact(failedLog));
      }
    } catch (error) {
      this.logger.warn(`${runKey} starts without the failed log of the flaky tests: ${reasonOf(error)}`);
    }
  }
}
