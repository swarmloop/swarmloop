import type { FlowRepository } from '../../../history/documents/flow.repository';
import type { CodeHostRegistry } from '../../../integrations/code-host/code-host.registry';
import type { RepositoryAccess } from '../../shared/git-work/repository-access';
import type { StepContext } from '../../step-core';
import type { StepResult } from '../../contract/step-contract';
import { noCiReason, withNoCiCode } from '../ci/no-ci';
import { report } from '../report/red';
import { finish } from '../report/result';
import { markReady } from './draft';
import { backToReview, staleGates } from './stale-gates';

/** No project has CI: the checks and the reviewers are the gate, so the run ends skipped with its merge requests ready. */
export async function endWithoutCi(
  deps: { flows: FlowRepository; registry: CodeHostRegistry; root: string; access: RepositoryAccess },
  ctx: StepContext,
  dropped: string[],
): Promise<StepResult> {
  if (await staleGates(ctx, deps.root, await deps.flows.activePhases(ctx.opened.run.id), deps.access)) {
    return backToReview(ctx, deps.flows);
  }
  await markReady(ctx, deps.registry);
  const reason = noCiReason(dropped);
  return withNoCiCode(finish('ok', report(ctx.opened, reason), 'skipped', reason));
}
