import {
  implementation,
  type ImplementationResult,
} from '../../../agent-result/definitions/implementation/implementation';
import { assertUncommitted } from '../../../git/worktree-git';
import type { EnvironmentService } from '../../../environment/environment.service';
import { withEnvironment } from '../../../environment/project/note';
import type { ModelStepContext } from '../../agent-step';
import { ARTIFACTS } from '../../contract/artifacts';
import { rerunFailed } from './failed-commands';
import { checksStillRed } from '../implement.prompts';
import { isChecksReturn } from '../../follow-up';
import type { Followed, FirstLaunch, VisitStart } from '../state/produce-state';
import { writtenMounts } from '../../shared/git-work/repository-access';

/** The follow-ups a checks return gets in one visit while its failed commands are still red. */
const MAX_CHECK_FOLLOW_UPS = 2;

/** Sends the failed commands of a checks or pipeline return again while they stay red, up to the follow-up limit. */
export async function rerunChecks(
  environments: EnvironmentService,
  ctx: ModelStepContext,
  start: VisitStart,
  first: FirstLaunch,
  state: Followed,
  pipelineReturn: boolean,
): Promise<Followed> {
  const { workplace } = first;
  let { value, corrected } = state;
  if (!isChecksReturn(start.notes) && !pipelineReturn) {
    return { value, corrected };
  }
  // A rerun inside the step's start joins it: it must not wait for memory that start holds until the step ends.
  const place = ctx.heldStart ? { ...workplace.place, heldStart: ctx.heldStart } : workplace.place;
  // Read once for this visit: every rerun below takes the same matcher.
  const waits = await environments.namedByPipeline(place);
  let red = await rerunFailed(environments, await ctx.reread(ARTIFACTS.issues), place, waits);
  for (let sent = 0; red.length > 0 && sent < MAX_CHECK_FOLLOW_UPS; sent++) {
    const again = await ctx.launch({
      ...workplace.sameWorkplace,
      prompt: withEnvironment(checksStillRed(red, implementation.name), workplace.executionRules),
      result: implementation,
      check: first.asked,
    });
    await assertUncommitted(writtenMounts(start.mounts), start.branch, workplace.heads);
    value = again.resultValue as ImplementationResult;
    corrected = value.plan?.length ? value.plan : corrected;
    red = await environments.rerun(place, red, waits);
  }
  return { value, corrected };
}
