import type { PlanMockup } from '../../../agent-result/definitions/plan/plan';
import type { DocumentRepository } from '../../../history/documents/document.repository';
import { ARTIFACTS } from '../../contract/artifacts';

/**
 * Every mockup the plan drew, oldest visit first. A visit that keeps an approved mockup sends no entry for it, so the
 * latest plan result alone does not name the file an earlier visit wrote; the latest entry of a screen is what is on disk.
 */
export async function drawnMockups(documents: DocumentRepository, runId: number): Promise<PlanMockup[]> {
  const artifact = ARTIFACTS.planResult;
  const bodies = await documents.bodiesOfKind(runId, artifact.kind);
  return bodies.flatMap((body) => artifact.parse(body).mockups ?? []);
}
