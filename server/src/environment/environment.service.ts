import { Injectable, Optional } from '@nestjs/common';
import { AppConfig } from '../config/env/env';
import { Clock } from '../core/clock';
import { HaltedRuns } from '../core/errors/halted-runs';
import { basename } from 'path';
import { git } from '../git/git';
import type { RunEntity } from '../history/entities';
import type { SandboxMount } from '../core/files/sandbox-mount';
import { checksDefinition } from './checks/definition';
import { checkRun, originHosts, readEnvironmentConfig } from './project/config';
import { SwarmloopError } from '../core/errors/swarmloop-error';
import { CheckCommandRepository } from '../history/commands/check-command.repository';
import { DocumentRepository } from '../history/documents/document.repository';
import { LiveHub } from '../live/live.hub';
import { CheckNetworks } from '../sandbox/containers/check-network';
import { RendererClient } from '../sandbox/render/renderer-client';
import { SandboxService } from '../sandbox/sandbox.service';
import { root } from '../history/files/run-paths';
import { ArtifactTurns } from './checks/browser/artifact-turns';
import { runBrowserCheck } from './checks/browser/browser-check';
import type { EnvironmentInput, FailedCommand, PreparedEnvironment } from './project/types';
import { ProjectEnvironments } from './project/environments';

@Injectable()
export class EnvironmentService extends ProjectEnvironments {
  constructor(
    config: AppConfig,
    clock: Clock,
    sandbox: SandboxService,
    private readonly repository: DocumentRepository,
    commands: CheckCommandRepository,
    @Optional() live?: LiveHub,
    @Optional() haltedRuns?: HaltedRuns,
    @Optional() renderer?: RendererClient,
    @Optional() networks?: CheckNetworks,
  ) {
    const turns = new ArtifactTurns();
    super({
      env: () => config.env,
      clock,
      sandbox,
      documents: repository,
      commands,
      live,
      halted: (key) => haltedRuns?.halted(key) ?? false,
      browser:
        renderer && networks
          ? (input, repo, entry, run) =>
              runBrowserCheck(
                {
                  config,
                  turns,
                  root: root(config),
                  clock,
                  sandbox,
                  networks,
                  renderer,
                  egress: () => sandbox.egress(),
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

  /**
   * The image of a checkout with no run, for a capture asked from the CLI: the manifest of its first mount at HEAD, with
   * the image the checked-out files define. No record is stored and no setup runs. Null when it describes no environment.
   */
  async detachedImage(input: Pick<EnvironmentInput, 'mounts' | 'runtime'>): Promise<PreparedEnvironment | null> {
    const mount = input.mounts[0];
    if (!mount) {
      return null;
    }
    const ref = await git(['-C', mount.hostPath, 'rev-parse', '--verify', 'HEAD^{commit}']);
    const config = await readEnvironmentConfig(mount.hostPath, ref);
    if (!config) {
      return null;
    }
    const record = { repo: basename(mount.hostPath), ref, config };
    const { launch, image } = await this.launchFor(input.runtime, record, mount, await checksDefinition(mount, record));
    return { launch, record: { ...record, image }, origins: config.hosts ? await originHosts(mount.hostPath) : [] };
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
      const config = await readEnvironmentConfig(mount.hostPath, ref);
      const body = JSON.stringify(config ? { repo, ref, config } : null);
      await this.repository.putDocument(run, `environment:${repo}`, body);
      await this.repository.putDocument(run, 'environment', body);
    }
  }
}
