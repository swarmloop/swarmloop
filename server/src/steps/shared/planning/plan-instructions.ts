import type { SandboxMount } from '../../../core/files/sandbox-mount';
import { repositoryScreens } from '../../../environment/screens/repository-screens';
import { designRulesOf, skillInstructionsFor } from '../git-work/project-rules';

/**
 * The plan role's instructions for every launch in the plan chat: the plan skill with its Split section when the run
 * may split and its Screens section when the first repository names screens, then the project's rules. One text for
 * the plan visit, a person's message, a planner turn and a coverage correction, so a chat sees one. A caller that has read the
 * screens already passes `known`.
 */
export async function planInstructions(
  names: string[],
  mounts: SandboxMount[],
  split: boolean,
  known?: { screens: boolean },
): Promise<(runtime: string) => string> {
  const screens = known?.screens ?? Boolean(mounts[0] && (await repositoryScreens(mounts[0].hostPath))?.environment);
  return skillInstructionsFor('plan', names, mounts, await designRulesOf(mounts), { split, screens });
}
