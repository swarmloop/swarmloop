import type { StepCapabilities } from '../contract/step-contract';
import { StepKernel } from '../step-kernel';
import { Injectable } from '@nestjs/common';
import { CheckoutRepository } from '../../history/accounts/checkout.repository';
import { root } from '../../history/files/run-paths';
import { StepName } from '../../contract/steps/steps';
import { assignCodeHost, type CodeHostName } from '../../integrations/code-host/code-host.registry';
import { SwarmloopError } from '../../core/errors/swarmloop-error';
import { reportFailure } from '../shared/visits/step-failure';
import { gitDetail, originUrl } from '../../git/git';
import { BaseStep } from '../base-step';
import { StepContext } from '../step-core';
import { CheckoutService } from '../shared/git-work/checkout.service';
import { RepositoryAccess } from '../shared/git-work/repository-access';
import {
  assertRepoAllowed,
  CHECKOUT_NAME,
  listGitProjects,
  repoAllowed,
  resolveCheckoutPath,
  storedProjects,
} from '../../config/agents/checkout-path';
import { ARTIFACTS } from '../contract/artifacts';
import type { InputSpec, StepFailure, StepInput, StepResult } from '../contract/step-contract';

/** The requirements record must exist to start. Prepare does not read it, so it is not loaded. */
const INPUTS = {
  requirements: { artifact: ARTIFACTS.requirements, need: 'start', late: true },
} as const satisfies InputSpec;

@Injectable()
export class PrepareStep extends BaseStep<typeof INPUTS> {
  readonly name: StepName = 'prepare';
  readonly inputs = INPUTS;
  /** The repos, added repos and pending repos documents are written for prepare by `ProjectAppendService`. */
  readonly outputs = [ARTIFACTS.repos, ARTIFACTS.addedRepos, ARTIFACTS.pendingRepos];
  override readonly capabilities: StepCapabilities = { revisesRequirements: true };

  constructor(
    kernel: StepKernel,
    private readonly checkouts: CheckoutRepository,
    private readonly worktrees: CheckoutService,
    private readonly access: RepositoryAccess,
  ) {
    super(kernel);
  }

  protected override failureOf(error: unknown): StepFailure {
    return reportFailure(this.name, error, undefined, error instanceof SwarmloopError ? undefined : gitDetail(error));
  }

  protected async work(_input: StepInput<typeof INPUTS>, ctx: StepContext): Promise<StepResult> {
    const { opened } = ctx;
    const { key } = opened.run;
    const selected = storedProjects(opened.run.projects).map((name) => ({ name, path: '' }));
    const checkouts: { name: string; path: string }[] = selected.length > 0 ? selected : await this.allowedRows();
    if (checkouts.length === 0) {
      throw new SwarmloopError('projects is missing');
    }
    const readOnly = await this.access.readOnly(opened.run);
    const hosts: (CodeHostName | null)[] = [];
    for (const checkout of checkouts) {
      await ctx.activity(
        `Prepare worktree ${checkout.name}`,
        async () => {
          const located = await this.worktrees.prepareCheckout(
            key,
            checkout,
            opened.run.prompt,
            opened.run.startedBy,
            opened.run.codeHost,
            readOnly.includes(checkout.name),
          );
          hosts.push(await this.worktrees.classified(located));
        },
        () => 'ready',
      );
    }
    assignCodeHost(opened.run, hosts, true);
    return {
      route: { to: 'next' },
      summary: [
        `${opened.startedAt} prepare done`,
        'Run unit tests from the worktree. The shared Docker stack can serve only one worktree at a time.',
      ].join('\n'),
      outputs: [],
      handoff: `- prepared ${checkouts.map((checkout) => checkout.name).join(', ')}\n`,
    };
  }

  async listClones(): Promise<{ name: string }[]> {
    const rows = await this.allowedRows();
    return rows.map((row) => ({ name: row.name }));
  }

  private async allowedRows(): Promise<{ name: string; path: string }[]> {
    const rows = await this.checkouts.listCheckouts();
    return rows.filter((row) => repoAllowed(this.config.env.SWARMLOOP_REPOS, row.name));
  }

  listProjects(): { projects: string[] } {
    return {
      projects: listGitProjects(root(this.config), this.config.env.CHECKOUTS_ROOT, this.config.env.SWARMLOOP_REPOS),
    };
  }

  async addClone(name: string): Promise<{ name: string }> {
    const trimmed = name.trim();
    if (!CHECKOUT_NAME.test(trimmed)) {
      throw new SwarmloopError('checkout name is invalid');
    }
    assertRepoAllowed(this.config.env.SWARMLOOP_REPOS, trimmed);
    const path = resolveCheckoutPath(root(this.config), this.config.env.CHECKOUTS_ROOT, trimmed, '');
    const located = { name: trimmed, path };
    this.worktrees.assertCheckout(located);
    await this.worktrees.assertGit(located);
    const origin = await originUrl(path, trimmed, 'origin failed');
    await this.checkouts.saveCheckout(trimmed, '', origin ?? '');
    return { name: trimmed };
  }
}
