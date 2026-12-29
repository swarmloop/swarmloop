import { Injectable, Optional } from '@nestjs/common';
import { AppConfig } from '../config/env/env';
import { Clock } from '../core/clock';
import { HaltedRuns } from '../core/errors/halted-runs';
import { basename } from 'path';
import { git } from '../git/git';
import type { RunEntity } from '../history/entities';
import type { SandboxMount } from '../core/files/sandbox-mount';
import { checkRun, readEnvironmentConfig } from './project/config';
import { SwarmloopError } from '../core/errors/swarmloop-error';
import { CheckoutRepository } from '../history/accounts/checkout.repository';
import { CheckCommandRepository } from '../history/commands/check-command.repository';
import { DocumentRepository } from '../history/documents/document.repository';
import { KeptNeedsRepository } from '../history/stats/kept-needs.repository';
import { LiveHub } from '../live/live.hub';
import { CheckNetworks } from '../sandbox/containers/check-network';
import { RendererClient } from '../sandbox/render/renderer-client';
import { SandboxService } from '../sandbox/sandbox.service';
import { root } from '../history/files/run-paths';
import { runBrowserCheck } from './checks/browser/check-run';
import type { EnvironmentInput, FailedCommand, PreparedEnvironment } from './project/types';
import { ProjectEnvironments } from './project/environments';
import { ProjectServices } from './services/with-services';

@Injectable()
export class EnvironmentService extends ProjectEnvironments {
  constructor(
    config: AppConfig,
    clock: Clock,
    sandbox: SandboxService,
    private readonly repository: DocumentRepository,
    commands: CheckCommandRepository,
    checkouts: CheckoutRepository,
    @Optional() live?: LiveHub,
    @Optional() haltedRuns?: HaltedRuns,
    @Optional() renderer?: RendererClient,
    @Optional() networks?: CheckNetworks,
    /** The one start of a project's services, for the checks, the captures and the agent. */
    @Optional() readonly services?: ProjectServices,
    @Optional() keptNeeds?: KeptNeedsRepository,
  ) {
    const halted = (key: string) => haltedRuns?.halted(key) ?? false;
    const signal = haltedRuns ? (key: string) => haltedRuns.signal(key) : undefined;
    super({
      config,
      env: () => config.env,
      clock,
      sandbox,
      documents: repository,
      commands,
      checkouts,
      live,
      halted,
      signal,
      services,
      networks,
      keptNeeds,
      browser:
        renderer && networks
          ? (input, repo, entry, run) =>
              runBrowserCheck(
                {
                  root: root(config),
                  clock,
                  sandbox,
                  networks,
                  renderer,
                  halted,
                  services,
                },
                input,
                repo,
                entry,
                run,
              )
          : undefined,
    });
    haltedRuns?.onHalted((key) => this.stopWaiting(key));
  }

  /** The image the checks run in, for a screen capture that serves the project from it. Null when no repository defines one. */
  checkImage(input: EnvironmentInput): Promise<PreparedEnvironment | null> {
    return this.prepareForChecks(input);
  }

  /** The check commands the run's repositories list, from the environment the run stored. */
  async checkCommands(input: Pick<EnvironmentInput, 'run' | 'key' | 'mounts'>): Promise<Omit<FailedCommand, 'tail'>[]> {
    const found: Omit<FailedCommand, 'tail'>[] = [];
    for (const mount of input.mounts) {
      const record = await this.record({ ...input, mounts: [mount] });
      found.push(...(record?.config.checks ?? []).map((check) => ({ repo: record!.repo, command: checkRun(check) })));
    }
    return found;
  }

  /**
   * The commands of a repository that its last checks visit skipped, and for the ones that passed before on the same
   * files the reason, by name.
   */
  async skippedChecks(key: string, repo: string): Promise<{ names: string[]; passed?: Record<string, string> } | null> {
    const stored = await this.repository.latestBody(key, `checks_skipped:${repo}`);
    return stored ? (JSON.parse(stored) as { names: string[]; passed?: Record<string, string> }) : null;
  }

  /** An explicit rebase adopts the new trusted base environment, never the agent's edited manifest. */
  async refreshAfterRebase(run: RunEntity, mounts: SandboxMount[], bases: ReadonlyMap<string, string>): Promise<void> {
    for (const mount of mounts) {
      const repo = basename(mount.hostPath);
      const selected = bases.get(repo);
      if (!selected) continue;
      const ref = await git(['-C', mount.hostPath, 'rev-parse', '--verify', `${selected}^{commit}`]).catch(() => '');
      if (!ref) throw new SwarmloopError(`${repo}: rebase environment base is missing`);
      const stored = await this.repository.latestBody(run.key, `environment:${repo}`);
      if (stored && (JSON.parse(stored) as { ref?: string } | null)?.ref === ref) continue;
      const config = await readEnvironmentConfig(mount.hostPath, ref, await this.deps.checkouts.originOf(repo));
      const body = JSON.stringify(config ? { repo, ref, config } : null);
      await this.repository.putDocument(run, `environment:${repo}`, body);
      await this.repository.putDocument(run, 'environment', body);
    }
  }
}
