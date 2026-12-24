import type { AppConfig } from '../../config/env/env';
import type { Clock } from '../../core/clock';
import type { ImplementationResult } from '../../agent-result/definitions/implementation/implementation';
import { root } from '../../history/files/run-paths';
import type { StepName } from '../../contract/steps/steps';
import type { EnvironmentService } from '../../environment/environment.service';
import { withEnvironment } from '../../environment/project/note';
import { assertUncommitted } from '../../git/worktree-git';
import type { DocumentRepository } from '../../history/documents/document.repository';
import type { PlanChatStore } from '../../history/backlog/plan-chat.store';
import type { ModelStepContext } from '../agent-step';
import { withAddedRepos } from '../follow-up';
import type { ExchangeFacts } from '../shared/starters/exchange-facts';
import { StarterExchange } from '../shared/starters/starter-exchange';
import { implementErrors } from './asking/asks';
import { mayAsk, takeAnswer } from './asking/question';
import type { FirstLaunch, VisitPrompt, VisitStart } from './state/produce-state';
import { answerRenders } from './screen-renders';
import type { ScreenCapture } from '../shared/screens/screen-capture';
import { unchangedSinceChecks } from './returns/unchanged-tree';
import type { AgentStepRepository } from '../../history/visits/agent-step.repository';
import { openWorkplace } from './state/workplace';

/** What the first launch of a visit needs from its step. */
interface VisitLaunchDeps {
  config: AppConfig;
  clock: Clock;
  environments: EnvironmentService;
  documents: DocumentRepository;
  planChat: PlanChatStore | undefined;
  agentSteps: AgentStepRepository;
  step: StepName;
  /** What the starter exchange checks a result against, read once for the visit. */
  facts: ExchangeFacts;
  capture: ScreenCapture | undefined;
}

/** Launches the agent of the visit, checks that it left its work uncommitted and takes the planner answer it carried. */
export async function launchFirst(
  deps: VisitLaunchDeps,
  ctx: ModelStepContext,
  start: VisitStart,
  prompt: VisitPrompt,
): Promise<FirstLaunch> {
  const { key, mounts, runtime, branch } = start;
  const { answer, ask, fullFor, full, added, continued, basePrompt } = prompt;
  const workplace = await openWorkplace(deps.environments, ctx, deps.step, {
    mounts,
    runtime,
    branch,
    basePrompt,
    documents: deps.documents,
  });
  const { executionRules } = workplace;
  // A visit that carries the planner's answer to its own question decides the rest itself: a new choice is an assumption.
  const mayQuestion =
    !answer &&
    (await mayAsk(ctx.opened.run, deps.planChat, {
      root: root(deps.config),
      env: deps.config.env,
      steps: deps.agentSteps,
    }));
  const exchange = new StarterExchange(deps.planChat, deps.clock);
  const { facts } = deps;
  // A visit that carries the planner's answer to its own question follows that answer, with or without a file change.
  const unchanged = unchangedSinceChecks(deps.documents, key, answer ? null : start.notes, mounts);
  const asked = async (value: unknown): Promise<string[]> =>
    implementErrors(ctx.opened.run, value as ImplementationResult, mayQuestion, exchange, facts, await unchanged());
  const first = await ctx.launch({
    prompt: workplace.prompt,
    mounts,
    allowHosts: workplace.allowHosts,
    manifestHosts: workplace.manifestHosts,
    project: workplace.project,
    projectFor: workplace.reproject,
    briefFor: (other) => withEnvironment(withAddedRepos(fullFor(other), added), executionRules),
    result: ask.definition,
    check: asked,
    briefing: { continued: continued !== null },
    freshPrompt: continued?.chatId ? withEnvironment(withAddedRepos(full, added), executionRules) : undefined,
  });
  const value = deps.capture
    ? await answerRenders({ capture: deps.capture, offer: prompt.renders }, ctx, key, prompt, {
        workplace,
        asked,
        value: first.resultValue as ImplementationResult,
      })
    : (first.resultValue as ImplementationResult);
  await assertUncommitted(mounts, branch, workplace.heads);
  await takeAnswer(deps.planChat, key, answer);
  return { workplace, exchange, mayQuestion, asked, value };
}
