import { Injectable } from '@nestjs/common';
import { isLegacyReport } from '../../../agent-result/definitions/review-report';
import type { ReviewReportResult } from '../../../agent-result/definitions/review-report';
import { Clock } from '../../../core/clock';
import { CheckCommandRepository } from '../../../history/commands/check-command.repository';
import { DocumentRepository } from '../../../history/documents/document.repository';
import type { RunEntity } from '../../../history/entities';
import { latest } from '../../../history/documents/latest-document';
import { FlowRepository } from '../../../history/documents/flow.repository';
import { RunRepository } from '../../../history/runs/run.repository';
import { VisitRepository } from '../../../history/visits/visit.repository';
import { ARTIFACTS } from '../../contract/artifacts';
import { pageVerdict, readReportFacts, type HeldRun, type ReportFactsDeps, type RoundReview } from './report-facts';
import { renderRunReport } from './report-text';
import { readStored } from './report-stored';

/** The report of a run, rendered in one place for the code review that stores it and the merge request that shows it. */
@Injectable()
export class RunReport {
  constructor(
    private readonly documents: DocumentRepository,
    private readonly visits: VisitRepository,
    private readonly flows: FlowRepository,
    private readonly checkCommands: CheckCommandRepository,
    private readonly runs: RunRepository,
    private readonly clock: Clock,
  ) {}

  private deps(): ReportFactsDeps {
    return {
      documents: this.documents,
      visits: this.visits,
      flows: this.flows,
      checkCommands: this.checkCommands,
      runs: this.runs,
      clock: this.clock,
    };
  }

  /** The report text for the model's parts. `round` holds the reviews of a round whose documents are not stored yet. */
  async renderParts(run: RunEntity, parts: ReviewReportResult, round: RoundReview[] = []): Promise<string> {
    return renderRunReport(await readReportFacts(this.deps(), run, round), parts);
  }

  /** The latest stored parts of the run, from its documents when the caller has them. Null when it has none, or they are of the old shape. */
  private async storedParts(run: RunEntity, held?: HeldRun): Promise<ReviewReportResult | null> {
    const kind = ARTIFACTS.reviewReportResult.kind;
    const body = held ? latest(held.documents, kind) : await this.documents.latestBody(run.key, kind);
    const parts = body ? readStored(() => ARTIFACTS.reviewReportResult.parse(body)) : null;
    return parts && !isLegacyReport(parts) ? parts : null;
  }

  /** The report text from the run's latest stored parts. Null when it has none, or they are of the old shape. */
  async render(run: RunEntity): Promise<string | null> {
    const parts = await this.storedParts(run);
    return parts ? this.renderParts(run, parts) : null;
  }

  /**
   * The same report for the run page: headed `Merged` or `Closed without a merge` once the run's outcome says so. The
   * page gives the run's documents and visits it has read, and they are not read again.
   */
  async renderForPage(run: RunEntity, held?: HeldRun): Promise<string | null> {
    const parts = await this.storedParts(run, held);
    if (!parts) return null;
    const facts = await readReportFacts(this.deps(), run, [], held);
    return renderRunReport({ ...facts, verdict: pageVerdict(run, facts.verdict) }, parts);
  }
}
