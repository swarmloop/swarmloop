import type { ReviewResult } from '../../../agent-result/definitions/review';
import type { DocumentRepository } from '../../../history/documents/document.repository';
import { reviewResultOf } from '../../contract/artifacts';

/** The document reads the latest requirements review of a run takes. */
export type RequirementsReviewReads = Pick<DocumentRepository, 'latestDocument' | 'latestCreatedAt'>;

/** The latest stored result of the requirements review of a run, with the id and write time of the document that holds it. */
export async function latestRequirementsReview(
  documents: RequirementsReviewReads,
  key: string,
): Promise<{ id: number; createdAt: string; result: ReviewResult } | null> {
  const artifact = reviewResultOf('requirements');
  const latest = await documents.latestDocument(key, artifact.kind);
  const createdAt = latest && (await documents.latestCreatedAt(key, artifact.kind));
  return latest && createdAt ? { id: latest.id, createdAt, result: artifact.parse(latest.body) } : null;
}
