import { Injectable, Optional } from '@nestjs/common';
import { AppConfig } from '../../../config/env/env';
import { agentsFor } from '../../../config/agents/agents';
import { ERROR_CODES } from '../../../contract/reasons/error-codes';
import { Clock } from '../../../core/clock';
import { RunSettings } from '../../../history/accounts/run-settings';
import { RunRepository } from '../../../history/runs/run.repository';
import { storedState } from '../../../history/run-state';
import { RuntimeCooldownRepository } from '../../../history/waits/runtime-cooldown.repository';
import { PersonalCredentials } from '../../../auth/tokens/personal-credentials.service';
import { cooldownKeys } from './limit-failover';

/**
 * A person's Resume says the limit is over: the cooldown rows that hold a waiting run go, so every run on the same
 * runtime and credential goes on. The automatic resume comes only once a key is free, so it deletes nothing.
 */
@Injectable()
export class LimitRelease {
  constructor(
    private readonly config: AppConfig,
    private readonly clock: Clock,
    private readonly cooldowns: RuntimeCooldownRepository,
    private readonly runSettings: RunSettings,
    @Optional() private readonly runs?: RunRepository,
    @Optional() private readonly credentials?: PersonalCredentials,
  ) {}

  async release(key: string): Promise<void> {
    const run = await this.runs?.findRun(key);
    if (!run || run.status !== 'waiting' || storedState(run).reason?.code !== ERROR_CODES.RUNTIME_LIMIT) return;
    const { run: current, person } = await this.runSettings.of(run);
    const runtimes = agentsFor(this.config.env, current, run.currentStep).map((agent) => agent.runtime);
    const keys = await cooldownKeys(run, runtimes, this.runs, this.credentials, person);
    if ((await this.cooldowns.earliest(keys)).resumeAt > this.clock.now()) {
      await this.cooldowns.release(keys);
    }
  }
}
