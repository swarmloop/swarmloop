import type { AppConfig } from '../../config/env/env';
import type { Clock } from '../../core/clock';
import type { ImplementationResult } from '../../agent-result/definitions/implementation/implementation';
import { root } from '../../history/files/run-paths';
import { withEnvironment } from '../../environment/project/note';
import { assertUncommitted } from '../../git/worktree-git';
import type { DocumentRepository } from '../../history/documents/document.repository';
import type { PlanChatStore } from '../../history/backlog/plan-chat.store';
import type { ModelStepContext } from '../agent-step';
import { withAddedRepos } from '../follow-up';
import type { ExchangeFacts } from '../shared/starters/exchange-facts';
import { StarterExchange } from '../shared/starters/starter-exchange';
import { implementErrors } from './asking/asks';
import { mayAsk, takeAnswers } from './asking/question';
import type { FirstLaunch, VisitStart } from './state/produce-state';
import type { VisitPrompt } from './visit-prompt';
import { answerRenders } from './screen-renders';
import type { ScreenCapture } from '../shared/screens/screen-capture';
import { unchangedSinceChecks } from './returns/unchanged-tree';
import type { AgentStepRepository } from '../../history/visits/agent-step.repository';
import type { OpenWorkplace } from './state/workplace';
import { writtenMounts } from '../shared/git-work/repository-access';

/** What the first launch of a visit needs from its step. */
export interface VisitLaunchDeps {
  config: AppConfig;
  clock: Clock;
  documents: DocumentRepository;
  planChat: PlanChatStore | undefined;
  agentSteps: AgentStepRepository;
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
  workplace: OpenWorkplace,
): Promise<FirstLaunch> {
  const { key, mounts, branch } = start;
  const { answers, ask, instructionsFor, full, added, continued } = prompt;
  const { executionRules } = workplace;
  // A visit that carries the planner's answers to its own question decides the rest itself: a new choice is an assumption.
  const mayQuestion =
    answers.length === 0 &&
    (await mayAsk(ctx.opened.run, deps.planChat, {
      root: root(deps.config),
      env: deps.config.env,
      steps: deps.agentSteps,
    }));
  const exchange = new StarterExchange(deps.planChat, deps.clock);
  const { facts } = deps;
  // A visit that carries the planner's answers to its own question follows them, with or without a file change.
  const unchanged = unchangedSinceChecks(
    deps.documents,
    key,
    answers.length > 0 ? null : start.notes,
    writtenMounts(mounts),
  );
  const asked = async (value: unknown): Promise<string[]> =>
    implementErrors(ctx.opened.run, value as ImplementationResult, mayQuestion, exchange, facts, await unchanged());
  const first = await ctx.launch({
    prompt: workplace.prompt,
    mounts,
    allowHosts: workplace.allowHosts,
    manifestHosts: workplace.manifestHosts,
    project: workplace.project,
    projectFor: workplace.reproject,
    briefFor: () => withEnvironment(withAddedRepos(full, added), executionRules),
    instructionsFor,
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
  await assertUncommitted(writtenMounts(mounts), branch, workplace.heads);
  await takeAnswers(deps.planChat, key, answers);
  return { workplace, exchange, mayQuestion, asked, value };
}
