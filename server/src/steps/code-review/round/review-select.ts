import { reviewRecoveredDefinition } from '../../../agent-result/definitions/review';
import type { ReviewResult } from '../../../agent-result/definitions/review';
import { readResult } from '../../../agent-result/read-result';
import { latestReview } from '../../../agent-result/stored-review';
import type { StepEventLog } from '../../../history/documents/step-event.log';
import type { DocumentRepository } from '../../../history/documents/document.repository';
import type { DocumentDraft } from '../../../history/visits/visit';
import { opinionOf, reviewDocuments } from '../report/record';
import type { Opinion } from '../report/record';
import { REVIEWERS } from '../report/reviewer';
import type { Reviewer } from '../report/reviewer';

interface Selection {
  kept: Opinion[];
  pending: Reviewer[];
  recovered: DocumentDraft[];
}

interface SelectInput {
  key: string;
  runId: number;
  fresh: boolean;
  retry: boolean;
  /** The attempt of the code-review visit that was interrupted. Set when `retry`. */
  attemptId: string | null;
  /** Whether the stored review `kind` counts for this generation and these files. */
  counts: (kind: string) => Promise<boolean>;
}

/** The latest stored review of a reviewer, as an opinion. */
async function storedOpinion(documents: DocumentRepository, key: string, reviewer: Reviewer): Promise<Opinion | null> {
  const review = await latestReview(documents, key, reviewer.name);
  return review ? opinionOf(reviewer.kind, review) : null;
}

/** The review a reviewer sent before its process died, read from what its agent said in the interrupted attempt. */
async function recoveredOpinion(
  events: Pick<StepEventLog, 'agentText'>,
  runId: number,
  attemptId: string | null,
  reviewer: Reviewer,
): Promise<Opinion | null> {
  if (attemptId === null) {
    return null;
  }
  const said = await events.agentText(runId, `code-review-${reviewer.name}`, attemptId);
  const read = readResult(reviewRecoveredDefinition(reviewer.name), said.join('\n'));
  return read.ok ? opinionOf(reviewer.kind, read.value as ReviewResult) : null;
}

/** Keeps an opinion that counts. True when the opinion was kept. */
function take(round: Selection, opinion: Opinion | null, keeps: boolean): boolean {
  if (opinion && keeps) {
    round.kept.push(opinion);
    return true;
  }
  return false;
}

export async function selectReviewers(
  documents: DocumentRepository,
  events: Pick<StepEventLog, 'agentText'>,
  input: SelectInput,
): Promise<Selection> {
  const { key, runId, fresh, retry, attemptId, counts } = input;
  const round: Selection = { kept: [], pending: [], recovered: [] };
  for (const reviewer of REVIEWERS) {
    if (fresh) {
      round.pending.push(reviewer);
      continue;
    }
    const stored = (await counts(reviewer.kind)) ? await storedOpinion(documents, key, reviewer) : null;
    if (take(round, stored, retry || stored?.decision === 'ok')) {
      continue;
    }
    const found = retry ? await recoveredOpinion(events, runId, attemptId, reviewer) : null;
    if (take(round, found, true) && found) {
      round.recovered.push(...reviewDocuments(found));
      continue;
    }
    round.pending.push(reviewer);
  }
  return round;
}
