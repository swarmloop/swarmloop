import type { DocumentRepository } from '../../../history/documents/document.repository';
import type { StepStatEntity } from '../../../history/entities';
import type { VisitRepository } from '../../../history/visits/visit.repository';
import type { DocumentDraft } from '../../../history/visits/visit';
import { ARTIFACTS } from '../../contract/artifacts';
import { textDocument } from '../visits/handoff';

/** A failed visit keeps all validation errors with that visit, for the next launch of that agent. */
export function answerErrorsDocument(errors: string[]): DocumentDraft {
  return { ...textDocument(ARTIFACTS.answerErrors.kind, ARTIFACTS.answerErrors.format(errors)), perVisit: true };
}

/** The errors stored as the answer-errors document of each of the given visits of the run, by the visit's stat id. */
export async function answerErrorsOf(
  deps: { documents: DocumentRepository },
  runId: number,
  statIds: number[],
): Promise<Map<number, string[]>> {
  const byVisit = new Map<number, string[]>();
  for (const { stepStatId, body } of await deps.documents.bodiesOfVisits(runId, ARTIFACTS.answerErrors.kind, statIds)) {
    byVisit.set(stepStatId, ARTIFACTS.answerErrors.parse(body));
  }
  return byVisit;
}

/** The errors of the latest failed visit of `step` among the run's stats; a later successful visit leaves none. */
export async function answerErrorsFrom(
  deps: { documents: DocumentRepository },
  stats: StepStatEntity[],
  runId: number,
  step: string,
): Promise<string[] | undefined> {
  const last = stats.filter((stat) => stat.step === step).at(-1);
  if (last?.status !== 'failed') {
    return undefined;
  }
  return (await answerErrorsOf(deps, runId, [last.id])).get(last.id);
}

/** Errors belong to the latest failed visit of this run and agent; a later successful visit leaves none. */
export async function storedAnswerErrors(
  deps: { documents: DocumentRepository; visits: VisitRepository },
  runId: number,
  step: string,
): Promise<string[] | undefined> {
  return answerErrorsFrom(deps, await deps.visits.listStats(runId), runId, step);
}
