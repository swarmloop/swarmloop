import type { RunEntity } from '../../history/entities';
import type { Clock } from '../../core/clock';
import type { SwarmloopEnv } from '../../config/env/env';
import type { StepName } from '../../contract/steps/steps';
import type { ModelStepContext } from '../agent-step';
import { appendImpact, appendMechanisms } from '../shared/visits/handoff';
import { skillMessage } from '../shared/prompts/skill-prompt';
import type { RuntimeName } from '../../integrations/agent-runtime/runtime-name';
import { appendAgents, plannerAgentsSection } from '../shared/planning/planner-agents';
import { askedAgain, askerOf } from '../shared/questions/question-parts';
import { requirementsSection } from '../shared/planning/coverage-correction';
import type { Requirement } from '../../contract/documents/requirement-list';
import { completePlan, type PlanDrawing, type PlanResult } from '../../agent-result/definitions/plan/plan';
import { resultPromptFor } from '../../agent-result/result-prompt';
import { askPicturesErrors, planErrors } from '../shared/planning/answer-checks/plan-errors';
import type { ExchangeFacts } from '../shared/starters/exchange-facts';
import { StarterExchange } from '../shared/starters/starter-exchange';
import { looksErrors, type LooksDeps } from './drawings/approved-image';
import { drawingErrors, drawPictures, latestDrawings, type DrawingRender, type DrawnPicture } from './drawings/draw';
import { seeRenders } from './drawings/see-renders';
import { checkedPageLines, drawingPromptLines } from './drawings/prompt-lines';
import { pageErrors } from '../shared/screens/page-write';
import { approvableOf, drawingRender, type DrawingDeps } from './drawings/visit-pictures';
import { lastAskedDrawings } from './drawings/asked-pictures';
import { listRunImages } from '../../history/files/run-image-list';
import { planContinue, planFollowUp } from './plan.prompts';
import { withAddedRepos } from '../follow-up';
import type { PlanLaunch, PlanReads, PlanVisit } from './visit-state';

/** What the plan step lends to the launch of a visit. */
export interface PlanLaunchDeps extends DrawingDeps {
  env: SwarmloopEnv;
  clock: Clock;
  step: StepName;
  exchangeFacts: (run: RunEntity) => Promise<ExchangeFacts>;
  looks: LooksDeps;
}

/** The first prompt of the visit, the full prompt for a new chat on another agent (both ending with the added repos) and the agent's instructions. */
function promptsOf(
  deps: PlanLaunchDeps,
  requirements: string,
  ctx: ModelStepContext,
  reads: PlanReads,
  visit: PlanVisit,
): { first: string; briefFor: () => string; instructionsFor: (runtime: RuntimeName) => string } {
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
    drawing,
    instructionsFor,
  } = visit;
  const agents = plannerAgentsSection(deps.env, ctx.opened.run, limits.maySplit);
  const render = { split: limits.maySplit, screens: Boolean(environment) };
  const fullFor = (chatReceived: string | null, resumed = false): string =>
    [
      skillMessage(
        'plan',
        requirements,
        names,
        [...listed(sections, list, resumed && !subtask), agents],
        mounts,
        render,
      ),
      ...drawingPromptLines({ environment, pages: drawing.pages, baseline: drawing.baseline }),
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
    : fullFor(session.received, Boolean(session.chat?.chatId));
  return {
    first: withAddedRepos(chosen, added),
    briefFor: () => withAddedRepos(fullFor(null), added),
    instructionsFor,
  };
}

/** Launches the plan agent, shows the agent its renders and reads its result. */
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
  const facts = await deps.exchangeFacts(ctx.opened.run);
  const render = drawingRender(deps, ctx, visit);
  // The pictures the last accepted check drew, and the latest picture of each page and state across the checks.
  let current: DrawnPicture[] = [];
  let kept: DrawnPicture[] = [];
  // An ask again needs a picture this visit drew, or one the last ask showed that can still be approved.
  const nothingToAsk = async (read: PlanResult): Promise<boolean> => {
    if (kept.length > 0) return false;
    const images = await listRunImages(deps.config, ctx.opened.run.key);
    const approvable = await approvableOf(visit, images, read);
    return lastAskedDrawings(approvable, images, await reads.chat()).length === 0;
  };
  const check = async (value: unknown): Promise<string[]> => {
    const read = completePlan(value as Partial<PlanResult>);
    const errors = [
      ...planErrors(read, limits, subtask, visit.mechanisms, visit.names, visit.readOnly),
      ...pageErrors(
        visit.pages,
        read,
        (read.drawings ?? []).map((drawing) => drawing.page),
      ),
      ...exchange.check(ctx.opened.run, read, facts, deps.step),
      // A question the person answered before is not asked again: the agent is told the answer.
      ...(subtask ? [] : askedAgain(read.questions, facts.record, askerOf(ctx.opened.run, deps.step))),
      ...(await looksErrors(read, ctx.opened.run, deps.looks, visit.environment?.screens, visit.names)),
      ...drawingErrors(read, visit.drawing.pages),
    ];
    if (errors.length > 0) return errors;
    const drew = await drawnOf(render, read.drawings ?? []);
    // A drawing that fails to render goes back to the agent, so it redraws in the same launch.
    if (drew.errors.length > 0) return drew.errors;
    current = drew.drawn;
    kept = latestPictures([...kept, ...drew.drawn]);
    return askPicturesErrors(read, read.askPictures?.trim() ? await nothingToAsk(read) : false);
  };
  const options = { mounts: visit.mounts, continuePrompt: planContinue(), result: visit.asked, check };
  const first = await ctx.launch({
    ...options,
    prompt: prompts.first,
    briefFor: prompts.briefFor,
    instructionsFor: prompts.instructionsFor,
    briefing: { continued: visit.session.goesOn },
  });
  const seen = await seeRenders({
    key: ctx.opened.run.key,
    value: { drawn: current, value: first.resultValue },
    redraw: async (message) => {
      const again = await ctx.launch({
        ...options,
        prompt: `${message}\n\n${resultPromptFor(visit.asked, null)}`,
        briefFor: () => `${prompts.briefFor()}\n\n${message}`,
        instructionsFor: prompts.instructionsFor,
      });
      return { drawn: current, value: again.resultValue };
    },
  });
  // The drawings the stored plan result holds for the pages this visit draws stay, so an OK in a later visit keeps them.
  const carried = (reads.planned?.drawings ?? []).filter((drawing) => visit.drawing.pages.includes(drawing.page));
  const result = withDrawings(
    completePlan(seen.value as Partial<PlanResult>),
    latestDrawings([...carried, ...kept.map((picture) => picture.drawing)]),
  );
  return { result, check, exchange, instructionsFor: prompts.instructionsFor, drawn: () => kept };
}

/** The pictures of the render's drawings, or none for a project without screens. */
async function drawnOf(
  render: DrawingRender | null,
  drawings: PlanDrawing[],
): Promise<{ drawn: DrawnPicture[]; errors: string[] }> {
  return render ? drawPictures(render, drawings) : { drawn: [], errors: [] };
}

/** The latest picture of each page and state, in the order of their last drawing: a later one replaces an earlier one. */
function latestPictures(pictures: DrawnPicture[]): DrawnPicture[] {
  return latestDrawings(pictures.map((picture) => picture.drawing)).flatMap((drawing) =>
    pictures.filter((picture) => picture.drawing === drawing).slice(-1),
  );
}

/** The result with the drawings a visit kept set on it; no key when it kept none, so the stored result has none. */
export function withDrawings(result: PlanResult, drawings: PlanDrawing[] | undefined): PlanResult {
  return drawings?.length ? { ...result, drawings } : result;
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
