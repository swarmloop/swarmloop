import type { RunEntity } from '../../history/entities';
import type { Clock } from '../../core/clock';
import type { SwarmloopEnv } from '../../config/env/env';
import type { StepName } from '../../contract/steps/steps';
import type { ModelStepContext } from '../agent-step';
import { projectRules } from '../shared/git-work/project-rules';
import { appendImpact, appendMechanisms } from '../shared/visits/handoff';
import { skillPrompt } from '../shared/prompts/skill-prompt';
import { appendAgents, plannerAgentsSection } from '../shared/planning/planner-agents';
import { askedAgain, type AnsweredQuestion } from '../shared/questions/question-parts';
import { CONTRACT_KIND } from '../../contract/steps/subtask';
import { requirementsSection } from '../shared/planning/coverage-correction';
import type { Requirement } from '../../contract/documents/requirement-list';
import { completePlan, type PlanResult } from '../../agent-result/definitions/plan/plan';
import { resultPromptFor } from '../../agent-result/result-prompt';
import { planErrors } from '../shared/planning/answer-checks/plan-errors';
import { StarterExchange } from '../shared/starters/starter-exchange';
import type { ScreenCapture } from '../shared/screens/screen-capture';
import { looksErrors, type LooksDeps } from './mockups/approved-image';
import { drawMockups, mockupRender } from './mockups/draw';
import { checkedPageLines, mockupPromptLines } from './mockups/prompt-lines';
import { planContinue, planFollowUp } from './plan.prompts';
import { finished } from './messages';
import type { DrawnMockup, PlanLaunch, PlanReads, PlanVisit } from './visit-state';

/** What the plan step lends to the launch of a visit. */
export interface PlanLaunchDeps {
  env: SwarmloopEnv;
  clock: Clock;
  step: StepName;
  capture: ScreenCapture;
  parentDocument: (run: RunEntity, kind: string) => Promise<string | null>;
  answeredQuestions: (run: RunEntity, answers: string) => Promise<AnsweredQuestion[]>;
  looks: LooksDeps;
}

/** The first prompt of the visit and the full prompt for another runtime, both ending with the added repos. */
function promptsOf(
  deps: PlanLaunchDeps,
  requirements: string,
  ctx: ModelStepContext,
  reads: PlanReads,
  visit: PlanVisit,
): { first: string; briefFor: (target: string) => string } {
  const {
    names,
    mounts,
    impact,
    mechanismsText,
    sections,
    session,
    limits,
    added,
    list,
    subtask,
    asked,
    environment,
    checkPages,
    design,
  } = visit;
  const agents = plannerAgentsSection(deps.env, ctx.opened.run, limits.maySplit);
  const fullFor = (target: string, chatReceived: string | null, resumed = false): string =>
    [
      skillPrompt('plan', requirements, names, [...listed(sections, list, resumed && !subtask), agents], mounts, {
        split: limits.maySplit,
        rules: projectRules(names, mounts, target, resumed, design),
        screens: Boolean(environment),
      }),
      ...mockupPromptLines(environment),
      ...checkedPageLines(environment, checkPages),
      resultPromptFor(asked, chatReceived),
    ].join('\n\n');
  const chosen = session.goesOn
    ? appendAgents(
        appendMechanisms(
          appendImpact(planFollowUp(reads.answers, resultPromptFor(asked, session.received)), impact),
          mechanismsText,
        ),
        deps.env,
        ctx.opened.run,
        limits.maySplit,
      )
    : fullFor(session.runtime, session.received, Boolean(session.chat?.chatId));
  return {
    first: finished(chosen, added),
    briefFor: (other) => finished(fullFor(other, null), added),
  };
}

/** Launches the plan agent and reads its result. */
export async function launchPlan(
  deps: PlanLaunchDeps,
  requirements: string,
  ctx: ModelStepContext,
  reads: PlanReads,
  visit: PlanVisit,
): Promise<PlanLaunch> {
  const { limits, subtask } = visit;
  const prompts = promptsOf(deps, requirements, ctx, reads, visit);
  const exchange = new StarterExchange(undefined, deps.clock);
  const contract = subtask ? await deps.parentDocument(ctx.opened.run, CONTRACT_KIND) : null;
  // A question the person answered before is not asked again: the agent is told the answer.
  const record = await deps.answeredQuestions(ctx.opened.run, reads.answers);
  let made: DrawnMockup[] = [];
  const check = async (value: unknown): Promise<string[]> => {
    const read = completePlan(value as Partial<PlanResult>);
    const errors = [
      ...planErrors(read, limits, subtask, visit.mechanisms),
      ...exchange.check(ctx.opened.run, read, contract),
      ...(subtask ? [] : askedAgain(read.questions, record, deps.step)),
      ...(await looksErrors(read, ctx.opened.run, deps.looks, visit.environment?.screens)),
    ];
    // A page that fails to render goes back to the agent, so it redraws in the same launch.
    if (errors.length > 0) return errors;
    const drew = await drawn(deps, ctx, visit, read);
    made = drew.drawn;
    return drew.errors;
  };
  const first = await ctx.launch({
    prompt: prompts.first,
    briefFor: prompts.briefFor,
    mounts: visit.mounts,
    continuePrompt: planContinue(),
    briefing: { continued: visit.session.goesOn },
    result: visit.asked,
    check,
  });
  return { result: completePlan(first.resultValue as Partial<PlanResult>), check, exchange, drawn: () => made };
}

/** The mockups a result draws and the error lines of those that failed; none for a project without screens or a result without mockups. */
async function drawn(
  deps: PlanLaunchDeps,
  ctx: ModelStepContext,
  visit: PlanVisit,
  read: PlanResult,
): Promise<{ drawn: DrawnMockup[]; errors: string[] }> {
  const render = mockupRender(deps.capture, ctx, visit);
  if (!render || !read.mockups?.length) return { drawn: [], errors: [] };
  return drawMockups(render, read.mockups);
}

/**
 * The sections with the requirements list, unless the prompt resumes a chat that already holds it. Research answers the
 * list of a run in the chat the plan resumes; a subtask's list is built by the server, so that chat never held it.
 */
function listed(
  sections: { heading: string; body: string }[],
  list: Requirement[] | null | undefined,
  resumed: boolean,
): { heading: string; body: string }[] {
  return list && !resumed ? [...sections, requirementsSection(list)] : sections;
}
