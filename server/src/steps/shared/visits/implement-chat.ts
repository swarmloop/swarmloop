import { RunSettings } from '../../../history/accounts/run-settings';
import { join } from 'path';
import { Injectable } from '@nestjs/common';
import { resumableChat } from '../../../agent/run/session';
import { StepStopped } from '../../../agent/run/step-stopped';
import type { ResultDefinition } from '../../../agent-result/result-definition';
import { agentFor } from '../../../config/agents/agents';
import { AppConfig } from '../../../config/env/env';
import { isHostOutage, SwarmloopError } from '../../../core/errors/swarmloop-error';
import type { RunEntity } from '../../../history/entities';
import { root } from '../../../history/files/run-paths';
import { agentFailure } from '../agent-start/agent-result';
import { designRulesOf, skillInstructionsFor } from '../git-work/project-rules';
import { RepositoryAccess } from '../git-work/repository-access';
import { AgentDoor } from '../agent-start/agent-door';

/** The validated result, or the reason the agent gave none. */
export type ChatAnswer = { value: unknown } | { error: string };

/**
 * One question to the implement agent, outside its own step: in the implement chat of the run when it has one, else in
 * a new chat of the same agent. It has no tools and no file edits, and answers with the given result.
 */
@Injectable()
export class ImplementChat {
  constructor(
    private readonly door: AgentDoor,
    private readonly config: AppConfig,
    private readonly access: RepositoryAccess,
    private readonly runSettings: RunSettings,
  ) {}

  async ask(run: RunEntity, repos: string[], prompt: string, definition: ResultDefinition): Promise<ChatAnswer> {
    const env = this.config.env;
    const view = await this.runSettings.of(run);
    const { runtime, model, ...effort } = agentFor(env, view.run, 'implement');
    const dir = root(this.config);
    const mounts = await this.access.mounts(run, dir, run.key, repos, run.targetPath);
    const chat = await resumableChat(this.door.agentSteps, dir, run.key, 'implement', runtime);
    try {
      const step = chat?.chatId ? 'implement' : 'merge-request';
      const result = await this.door.outside(
        { step, by: 'machine', input: { texts: [prompt] } },
        {
          root: dir,
          run: view.run,
          language: view.language,
          key: run.key,
          step,
          mode: 'plan',
          tools: 'none',
          runtime,
          model,
          ...effort,
          timeLimitMs: env.IMPLEMENT_TIMEOUT_MS,
          prompt,
          result: definition,
          workspace: join(dir, 'worktrees', run.key),
          mounts,
          instructionsFor: skillInstructionsFor('implement', repos, mounts, await designRulesOf(mounts)),
        },
      );
      const failure = agentFailure(result, 'implement', 'plan');
      if (failure) {
        return { error: failure };
      }
      return result.resultValue === undefined
        ? { error: `the implement agent gave no ${definition.name}` }
        : { value: result.resultValue };
    } catch (error) {
      if (error instanceof StepStopped || isHostOutage(error)) throw error;
      return { error: error instanceof SwarmloopError ? error.message : `${definition.name} failed` };
    }
  }
}
