import { agentFor } from '../../config/agents/agents';
import { askedAgain, askerOf } from '../shared/questions/question-parts';
import type { RunEntity } from '../../history/entities';
import { Injectable } from '@nestjs/common';
import type {
  AgentProfile,
  ArtifactValue,
  InputSpec,
  StepCapabilities,
  StepInput,
  StepResult,
} from '../contract/step-contract';
import { StepKernel } from '../step-kernel';
import { existsSync, readdirSync, statSync } from 'fs';
import { basename, join } from 'path';
import { SwarmloopEnv } from '../../config/env/env';
import { root } from '../../history/files/run-paths';
import { StepName } from '../../contract/steps/steps';
import { SandboxService } from '../../sandbox/sandbox.service';
import { SwarmloopError } from '../../core/errors/swarmloop-error';
import { renderProjects, storedProjects } from '../../config/agents/checkout-path';
import { AgentStep, instructionsInput, lateInput, ModelStepContext, REQUIREMENTS_INPUT } from '../agent-step';
import { AgentDoor } from '../shared/agent-start/agent-door';
import { isSubtask, parseSubtasks, SUBTASKS_KIND } from '../../contract/steps/subtask';
import { assumptions, withHandoff } from '../shared/visits/handoff';
import { skillMessage } from '../shared/prompts/skill-prompt';
import { resumableChat } from '../../agent/run/session';
import { designRulesOf, skillInstructionsFor } from '../shared/git-work/project-rules';
import { RepositoryAccess } from '../shared/git-work/repository-access';
import { renderImpact, renderMechanisms, renderQuestions } from './record';
import { partMechanismErrors } from './part-mechanisms';
import type { Mechanism } from '../../agent-result/definitions/plan/mechanisms';
import { StarterExchange } from '../shared/starters/starter-exchange';
import { researchContinue } from './research.prompts';
import { researchFor, type CheckAnswer, type ResearchResult } from '../../agent-result/definitions/plan/research';
import { requirementErrors, requirementsToWrite } from './requirements';
import { checkAnswerErrors, checkPageErrors } from './check-pages';
import { pageNamesOf } from '../shared/screens/page-names';
import { resultPromptFor } from '../../agent-result/result-prompt';
import { runTitle } from '../../contract/documents/requirements-view';
import { ARTIFACTS } from '../contract/artifacts';
import type { Requirement } from '../../contract/documents/requirement-list';

const INPUTS = {
  requirements: REQUIREMENTS_INPUT,
  answers: lateInput(ARTIFACTS.answers),
  answeredQuestions: lateInput(ARTIFACTS.answeredQuestions),
  repos: lateInput(ARTIFACTS.repos),
  requirementList: lateInput(ARTIFACTS.requirementList),
  instructions: instructionsInput('research'),
} as const satisfies InputSpec;

@Injectable()
export class ResearchStep extends AgentStep<typeof INPUTS> {
  readonly inputs = INPUTS;
  readonly name: StepName = 'research';
  override readonly capabilities: StepCapabilities = { revisesRequirements: true };

  readonly outputs = [
    ARTIFACTS.questions,
    ARTIFACTS.repos,
    ARTIFACTS.impact,
    ARTIFACTS.mechanisms,
    ARTIFACTS.needs,
    ARTIFACTS.researchResult,
    ARTIFACTS.requirementList,
    ARTIFACTS.checkPages,
  ];

  constructor(
    kernel: StepKernel,
    sandbox: SandboxService,
    door: AgentDoor,
    private readonly access: RepositoryAccess,
  ) {
    super(kernel, sandbox, door);
  }

  protected profile(env: SwarmloopEnv, run?: RunEntity | null): AgentProfile {
    return {
      ...agentFor(env, run ?? null, 'research'),
      mode: 'plan',
      tools: 'plan',
      timeLimitMs: env.RESEARCH_TIMEOUT_MS,
      session: 'resume',
    };
  }

  override missingInput(key: string): Promise<string | null> {
    return Promise.resolve(existsSync(join(root(this.config), 'worktrees', key)) ? null : `worktrees/${key}`);
  }

  protected async produce(input: StepInput<typeof INPUTS>, ctx: ModelStepContext): Promise<StepResult> {
    const stored = storedProjects(ctx.opened.run.projects);
    const names = stored.length > 0 ? stored : listWorktrees(ctx.workspace);
    if (names.length === 0) {
      throw new SwarmloopError('worktrees is empty');
    }
    const answers = (await ctx.reread(ARTIFACTS.answers)) ?? '';
    const subtask = isSubtask(ctx.opened.run);
    const launched = await this.launchResearch(input, ctx, names, answers, subtask);
    const { result, exchange, storedList, pages } = launched;
    if (result.title?.trim() && !ctx.opened.run.title?.trim()) {
      await this.runs.recordTitle(ctx.opened.run, runTitle(result.title));
    }
    const repos = renderProjects(names);
    const list = await this.listToWrite(ctx, result, storedList, subtask);
    await ctx.write(ARTIFACTS.repos, ARTIFACTS.repos.parse(repos));
    const results = [
      { artifact: ARTIFACTS.impact, value: renderImpact(result.impact) },
      { artifact: ARTIFACTS.mechanisms, value: renderMechanisms(result.mechanisms) },
      { artifact: ARTIFACTS.researchResult, value: result },
      ...(list && JSON.stringify(list) !== JSON.stringify(storedList)
        ? [{ artifact: ARTIFACTS.requirementList, value: list }]
        : []),
      // Research records the pages the brief asks to check whenever the project names screens.
      ...(pages.length > 0 ? [{ artifact: ARTIFACTS.checkPages, value: result.checkPages ?? [] }] : []),
    ];
    // A subtask hands back what it asks, decides and leaves out through the one exchange; a run that is not a subtask asks a person.
    const outcome = subtask
      ? await exchange.act(ctx, result, {
          step: this.name,
          route: 'document',
          mayAsk: true,
          outputs: results,
          needsOutputs: [
            { artifact: ARTIFACTS.questions, value: '' },
            { artifact: ARTIFACTS.researchResult, value: result },
          ],
        })
      : null;
    if (outcome?.wait) {
      return outcome.wait;
    }
    if (subtask) await ctx.write(ARTIFACTS.needs, '');
    return this.researchEnd(ctx, { result, results, repos, subtask, assumed: outcome?.assumed ?? [] });
  }

  private async launchResearch(
    input: StepInput<typeof INPUTS>,
    ctx: ModelStepContext,
    names: string[],
    answers: string,
    subtask: boolean,
  ): Promise<{
    result: ResearchResult;
    exchange: StarterExchange;
    storedList: Requirement[] | null;
    pages: string[];
  }> {
    const prior = await ctx.reread(ARTIFACTS.handoff);
    const sections = withHandoff(answers.trim() ? [{ heading: 'Answers', body: answers }] : [], prior);
    const mounts = await this.access.mounts(ctx.opened.run, root(this.config), ctx.opened.run.key, names, null);
    const pages = await pageNamesOf(mounts);
    const asked = researchFor(subtask, pages.length > 0);
    const storedList = await ctx.reread(ARTIFACTS.requirementList);
    const design = await designRulesOf(mounts);
    // Research shares a chat with plan; its session records which definition was actually sent last.
    const promptFor = (received: string | null): string =>
      [
        skillMessage('research', input.requirements, names, sections, mounts),
        ...pageLines(pages),
        resultPromptFor(asked, received),
      ].join('\n\n');
    const { runtime } = this.profile(this.config.env, ctx.opened.run);
    const chat = await resumableChat(this.door.agentSteps, root(this.config), ctx.opened.run.key, 'research', runtime);
    const received = chat?.chatId ? (chat.resultName ?? null) : null;
    const exchange = new StarterExchange(undefined, this.clock);
    const facts = await this.exchangeFacts(ctx.opened.run);
    const parent = subtask ? await this.parentResearch(ctx.opened.run) : null;
    const epic = parent?.mechanisms ?? [];
    const parentAnswers = parent?.checkAnswers ?? null;
    const parentPages = subtask ? await this.parentPages(ctx.opened.run) : null;
    const agentResult = await ctx.launch({
      prompt: promptFor(received),
      briefFor: () => promptFor(null),
      instructionsFor: skillInstructionsFor('research', names, mounts, design),
      mounts,
      continuePrompt: researchContinue(asked),
      briefing: { continued: chat !== null },
      result: asked,
      check: (raw) => [
        ...checkPageErrors((raw as ResearchResult).checkPages, pages, parentPages),
        ...checkAnswerErrors((raw as ResearchResult).checkAnswers, pages, parentAnswers),
        ...exchange.check(ctx.opened.run, raw as ResearchResult, facts, this.name),
        ...(subtask
          ? partMechanismErrors(epic, (raw as ResearchResult).mechanisms ?? [])
          : [
              ...requirementErrors(storedList, (raw as ResearchResult).requirements),
              // A question the person answered before is not asked again: the agent is told the answer.
              ...askedAgain((raw as ResearchResult).questions, facts.record, askerOf(ctx.opened.run, this.name)),
            ]),
      ],
    });
    // A subtask asks `question`: its result has no `questions`.
    const given = agentResult.resultValue as ResearchResult;
    return { result: subtask ? { ...given, questions: [] } : given, exchange, storedList, pages };
  }

  /** The pages the run that started a subtask checks; none when it stored none. */
  private async parentPages(run: RunEntity): Promise<string[]> {
    const stored = await this.parentDocument(run, ARTIFACTS.checkPages.kind);
    return stored === null ? [] : ARTIFACTS.checkPages.parse(stored);
  }

  /** The mechanisms the epic lists and the answers it names as right; none when the epic stored no research result. */
  private async parentResearch(run: RunEntity): Promise<{ mechanisms: Mechanism[]; checkAnswers: CheckAnswer[] }> {
    const stored = await this.parentDocument(run, ARTIFACTS.researchResult.kind);
    const result = stored === null ? null : ARTIFACTS.researchResult.parse(stored);
    return { mechanisms: result?.mechanisms ?? [], checkAnswers: result?.checkAnswers ?? [] };
  }

  /** The requirements list the visit writes: the answer of the agent merged with the stored one and the parent's. */
  private async listToWrite(
    ctx: ModelStepContext,
    result: ResearchResult,
    storedList: Requirement[] | null,
    subtask: boolean,
  ): Promise<Requirement[] | null> {
    const { run } = ctx.opened;
    const parentList = await this.parentDocument(run, ARTIFACTS.requirementList.kind);
    return requirementsToWrite({
      stored: storedList,
      answered: result.requirements,
      parentList: parentList === null ? null : ARTIFACTS.requirementList.parse(parentList),
      parentTasks: parseSubtasks(await this.parentDocument(run, SUBTASKS_KIND)),
      taskId: run.taskId,
      subtask,
    });
  }

  private researchEnd(
    ctx: ModelStepContext,
    done: {
      result: ResearchResult;
      results: ArtifactValue[];
      repos: string;
      subtask: boolean;
      assumed: Parameters<typeof renderQuestions>[0];
    },
  ): StepResult {
    const { result, results, repos } = done;
    const questions = done.subtask ? '' : renderQuestions(result.questions);
    const paused = questions !== '';
    const assumed = done.assumed.length ? assumptions(renderQuestions(done.assumed)) : '';
    const detail = (paused ? questions : repos).trimEnd();
    const word = paused ? 'waiting' : 'done';
    const summary = [
      result.summary.length > 0
        ? `${result.summary.map((line) => `- ${line}`).join('\n')}\n`
        : `- chose ${repos.trim().split('\n').join(', ')}`,
      assumed,
    ]
      .filter(Boolean)
      .join('\n');
    return {
      route: paused ? { to: 'wait', reason: 'questions are open' } : { to: 'next' },
      summary: `${ctx.opened.startedAt} research ${word}\n${detail}`,
      outputs: [{ artifact: ARTIFACTS.questions, value: questions }, ...results],
      handoff: summary,
    };
  }
}

/** The line that tells the agent which pages the project's screens have; none for a project without screens. */
function pageLines(pages: string[]): string[] {
  return pages.length === 0
    ? []
    : [
        `This project's screens are: ${pages.join(', ')}. In checkPages, name only those the brief explicitly asks to check; none when it asks for no UI check.`,
      ];
}

function listWorktrees(directory: string): string[] {
  let names: string[];
  try {
    names = readdirSync(directory);
  } catch {
    throw new SwarmloopError('worktrees is not readable');
  }
  const dirs = names.filter((name) => !name.startsWith('.') && statSync(join(directory, name)).isDirectory()).sort();
  return dirs.length > 0 ? dirs : [basename(directory)];
}
