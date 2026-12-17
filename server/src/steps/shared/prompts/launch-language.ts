import { Injectable } from '@nestjs/common';
import { UserSettingRepository } from '../../../history/accounts/user-setting.repository';
import { RunRepository } from '../../../history/runs/run.repository';
import { starterOf } from '../../../history/runs/run-starter';
import type { AgentLaunchRequest } from '../agent-start/agent-launch-request';
import { agentLanguageRule } from './skill-prompt';

/** The language rule a launch starts with: the language the person it is for saved, English when there is none. */
@Injectable()
export class LaunchLanguage {
  constructor(
    private readonly settings: UserSettingRepository,
    private readonly runs: RunRepository,
  ) {}

  /** Read at every launch, so a change of the setting holds from the next one. */
  async ruleFor(request: Pick<AgentLaunchRequest, 'login' | 'run'>): Promise<string> {
    const { run } = request;
    const person =
      request.login !== undefined
        ? request.login
        : await starterOf(this.runs, { startedBy: run.startedBy ?? null, parentRunId: run.parentRunId ?? null });
    const saved = person ? await this.settings.read(person) : null;
    return agentLanguageRule(saved?.language);
  }
}
