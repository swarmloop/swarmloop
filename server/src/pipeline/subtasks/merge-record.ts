import { Injectable, Logger, Optional } from '@nestjs/common';
import type { RunEntity } from '../../history/entities';
import { DocumentRepository } from '../../history/documents/document.repository';
import { RunRepository } from '../../history/runs/run.repository';
import { ARTIFACTS } from '../../steps/contract/artifacts';
import { MergeOutcomeRecord } from '../../steps/shared/publishing/merge-outcome';
import { ReportRefresh } from '../../steps/shared/reports/report-refresh';
import type { SubtaskMergeRequest } from '../../steps/shared/subtasks/subtask-ops';
import { settledAt } from '../../steps/shared/subtasks/subtask-settled-at';

/** What the parent writes down when it merged the requests of a subtask run: the outcome, by the one writer, and its report. */
@Injectable()
export class SubtaskMergeRecord {
  private readonly logger = new Logger(SubtaskMergeRecord.name);

  constructor(
    private readonly runs: RunRepository,
    private readonly documents: DocumentRepository,
    private readonly outcomes: MergeOutcomeRecord,
    @Optional() private readonly reportRefresh?: ReportRefresh,
  ) {}

  async recordMerged(
    parent: RunEntity,
    run: RunEntity,
    merge: { requests: SubtaskMergeRequest[]; readOnly: readonly string[] },
  ): Promise<void> {
    await this.outcomes.record(run, async () => ({
      records: merge.requests.map(({ project, iid, url }) => ({ project, iid, url })),
      delivery: await this.documents.latestBody(run.key, ARTIFACTS.delivery.kind),
      readOnly: merge.readOnly,
    }));
    await this.refreshReport(parent);
  }

  /** The ISO time a task of the parent was merged or skipped, or null when it is not settled or the time is not known. */
  async settledAt(parent: RunEntity, taskId: string): Promise<string | null> {
    return settledAt(this.runs, this.documents, parent, taskId);
  }

  /** Makes the parent's report current at a task merge. No step scope is open, so a failure is a warning; the next step end tries again. */
  private async refreshReport(parent: RunEntity): Promise<void> {
    try {
      await this.reportRefresh?.refresh(parent);
    } catch (error) {
      this.logger.warn(
        `the report of ${parent.key} was not refreshed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
