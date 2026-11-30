import type { resumableChat } from '../../agent/run/session';
import { resultPromptFor } from '../../agent-result/result-prompt';
import type { SandboxMount } from '../../core/files/sandbox-mount';
import { projectRules } from '../shared/git-work/project-rules';
import { skillPrompt } from '../shared/prompts/skill-prompt';
import type { resultTextFor } from './implement.prompts';

export type Ask = Parameters<typeof resultTextFor>[0];

/** The prompt of a pass for one agent runtime: the skill, the sections of the visit, the ask and its result text. */
export function fullPromptBuilder(
  skill: string,
  requirements: string,
  names: string[],
  sections: { heading: string; body: string }[],
  mounts: SandboxMount[],
  ask: Ask,
  touched?: { files: string[]; screens: boolean },
): (target: string) => string {
  return (target) =>
    [
      skillPrompt(skill, requirements, names, sections, mounts, {
        deferExecutionRules: true,
        rules: projectRules(names, mounts, target, false, touched?.files),
        screens: touched?.screens,
      }),
      ...ask.lines,
      resultPromptFor(ask.definition, null),
    ].join('\n\n');
}

/** The result text the resumed chat last received, or null when the chat is new. */
export function receivedOf(continued: Awaited<ReturnType<typeof resumableChat>>): string | null {
  return continued?.chatId ? (continued.resultName ?? null) : null;
}
