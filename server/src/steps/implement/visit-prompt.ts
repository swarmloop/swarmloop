import { resumableChat } from '../../agent/run/session';
import { resultPromptFor } from '../../agent-result/result-prompt';
import type { AppConfig } from '../../config/env/env';
import type { SandboxMount } from '../../core/files/sandbox-mount';
import { root } from '../../history/files/run-paths';
import type { AgentStepRepository } from '../../history/visits/agent-step.repository';
import type { RuntimeName } from '../../integrations/agent-runtime/runtime-name';
import type { ModelStepContext } from '../agent-step';
import { ARTIFACTS } from '../contract/artifacts';
import { withAddedRepos } from '../follow-up';
import { skillInstructionsFor, type DesignRules } from '../shared/git-work/project-rules';
import { skillMessage } from '../shared/prompts/skill-prompt';
import { appendMechanisms } from '../shared/visits/handoff';
import { answerFollowUp, type readAnswer } from './asking/question';
import { implementFollowUp, resultTextFor } from './implement.prompts';
import type { RenderOffer } from './screen-renders';

export type Ask = Parameters<typeof resultTextFor>[0];

/** The texts of a pass: the role's instructions for a runtime, and the message of a new chat (the sections of the visit, the ask and its result text). */
export function fullPromptBuilder(
  skill: string,
  requirements: string,
  names: string[],
  sections: { heading: string; body: string }[],
  mounts: SandboxMount[],
  ask: Ask,
  design: (DesignRules | null)[],
  screens?: boolean,
): { instructionsFor: (runtime: RuntimeName) => string; full: string } {
  return {
    instructionsFor: skillInstructionsFor(skill, names, mounts, design, { screens }),
    full: [
      skillMessage(skill, requirements, names, sections, mounts, { deferExecutionRules: true, screens }),
      ...ask.lines,
      resultPromptFor(ask.definition, null),
    ].join('\n\n'),
  };
}

/** The prompt of the first launch, for a fresh chat and for a resumed one. */
export interface VisitPrompt {
  answer: Awaited<ReturnType<typeof readAnswer>>;
  ask: Ask;
  /** The role's skill and the project's rules for a runtime: the agent's instructions on every launch of the visit. */
  instructionsFor: (runtime: RuntimeName) => string;
  full: string;
  added: string | null;
  continued: Awaited<ReturnType<typeof resumableChat>>;
  basePrompt: string;
  /** The screens the plan touches that the agent may ask to render, or null. */
  renders: RenderOffer | null;
}

/** What of the visit's start the prompt of an implement pass reads. */
interface PromptStart {
  key: string;
  names: string[];
  mounts: SandboxMount[];
  plan: string;
  notes: string | null;
  merged: { heading: string; body: string }[];
  mechanisms: string | null;
  runtime: RuntimeName;
}

/**
 * The prompt of the first launch of an implement visit: the full message of a new chat, and the follow-up that a
 * resumed chat gets in its place. The instructions are the same for both.
 */
export async function visitPrompt(
  deps: { agentSteps: AgentStepRepository; config: AppConfig; reread: ModelStepContext['reread'] },
  start: PromptStart,
  visit: {
    requirements: string;
    answer: Awaited<ReturnType<typeof readAnswer>>;
    sections: { heading: string; body: string }[];
    ask: Ask;
    design: (DesignRules | null)[];
    renders: RenderOffer | null;
    subtask: boolean;
  },
): Promise<VisitPrompt> {
  const { answer, ask, renders } = visit;
  const { instructionsFor, full } = fullPromptBuilder(
    'implement',
    visit.requirements,
    start.names,
    visit.sections,
    start.mounts,
    ask,
    visit.design,
    renders !== null,
  );
  const added = await deps.reread(ARTIFACTS.addedRepos);
  const continued = await resumableChat(deps.agentSteps, root(deps.config), start.key, 'implement', start.runtime);
  const received = receivedOf(continued);
  const followUp = appendMechanisms(
    answer
      ? answerFollowUp(answer, resultTextFor(ask, received))
      : implementFollowUp(start.plan, start.notes, start.merged, received, visit.subtask, renders),
    start.mechanisms,
  );
  const basePrompt = withAddedRepos(continued?.chatId ? followUp : full, added);
  return { answer, ask, instructionsFor, full, added, continued, basePrompt, renders };
}

/** The result text the resumed chat last received, or null when the chat is new. */
export function receivedOf(continued: Awaited<ReturnType<typeof resumableChat>>): string | null {
  return continued?.chatId ? (continued.resultName ?? null) : null;
}
