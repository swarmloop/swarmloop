import { isEpic } from '../../contract/steps/subtask';
import { Injectable } from '@nestjs/common';
import { StepKernel } from '../step-kernel';
import { StepName } from '../../contract/steps/steps';
import { checkedRepoNames } from '../../git/repo-names';
import { BaseStep } from '../base-step';
import { StepContext } from '../step-core';
import { originUrl } from '../../git/git';
import { BranchCheckout } from '../shared/git-work/branch-checkout';
import { RunNames } from '../shared/reports/run-names';
import { GitRefusal } from '../shared/git-work/git-refusal';
import { RebasedPublisher } from '../shared/publishing/rebased-publisher';
import type { PlanMockup } from '../../agent-result/definitions/plan/plan';
import type { RunEntity } from '../../history/entities';
import { ARTIFACTS } from '../contract/artifacts';
import type { InputSpec, StepInput, StepResult } from '../contract/step-contract';

const INPUTS = {
  requirements: { artifact: ARTIFACTS.requirements, need: 'run' },
  repos: { artifact: ARTIFACTS.repos, need: 'start' },
  pipelineRef: { artifact: ARTIFACTS.pipelineRef, need: 'optional' },
  planResult: { artifact: ARTIFACTS.planResult, need: 'optional', late: true },
} as const satisfies InputSpec;

@Injectable()
export class BranchStep extends BaseStep<typeof INPUTS> {
  readonly name: StepName = 'branch';
  readonly inputs = INPUTS;
  readonly outputs = [];

  constructor(
    kernel: StepKernel,
    private readonly branches: BranchCheckout,
    private readonly names: RunNames,
    private readonly publisher: RebasedPublisher,
    private readonly refusal: GitRefusal,
  ) {
    super(kernel);
  }

  protected async work(input: StepInput<typeof INPUTS>, ctx: StepContext): Promise<StepResult> {
    const { run } = ctx.opened;
    const { key } = run;
    const repos = checkedRepoNames(input.repos ?? []);
    const splits = await this.splits(ctx);
    const lines = await this.names.store(run, repos, splits);
    const branchOf = (repo: string): string => lines.get(repo) ?? '';
    let name = [...new Set(repos.map(branchOf))].join(', ');
    // A run that has committed owns the commits of its branch. Before that, a branch of the same name was left by
    // an earlier run of this key, such as one removed in the panel.
    const committed = input.pipelineRef !== null;
    // The plan's drawn mockups are in the worktree before the branch exists. The switch carries them onto it.
    const mockups = await this.drawnMockups(run);
    await ctx.activity(
      `Check out ${name}`,
      async () => {
        for (const repo of repos) {
          await this.branches.checkout(key, repo, branchOf(repo), committed, mockups);
        }
      },
      () => `on ${name}`,
    );
    if (splits) {
      await ctx.activity(
        `Push ${name}`,
        () => this.push(key, repos, run),
        () => 'to origin',
      );
      const pushed = await this.names.store(run, repos, splits);
      name = [...new Set(repos.map((repo) => pushed.get(repo) ?? ''))].join(', ');
    }
    return {
      route: { to: 'next' },
      summary: `${ctx.opened.startedAt} branch done\n${name}`,
      outputs: [],
      handoff: `- checked out ${name}\n`,
    };
  }

  /**
   * Every mockup the plan drew, oldest visit first. A visit that keeps an approved mockup sends no entry for it, so the
   * latest plan result alone does not name the file an earlier visit wrote; the latest entry of a screen is what is on disk.
   */
  private async drawnMockups(run: RunEntity): Promise<PlanMockup[]> {
    const { artifact } = this.inputs.planResult;
    const bodies = await this.kernel.documents.bodiesOfKind(run.id, artifact.kind);
    return bodies.flatMap((body) => artifact.parse(body).mockups ?? []);
  }

  /** A run the planner split. Only a run that may split has a `subtasks` document to look for. */
  private async splits(ctx: StepContext): Promise<boolean> {
    return isEpic(ctx.opened.run) && ((await ctx.reread(ARTIFACTS.subtasks))?.length ?? 0) > 0;
  }

  /** The subtasks of a split run start from the feature branch, so it reaches origin before they do. A refused name is answered once. */
  private async push(key: string, repos: string[], run: RunEntity): Promise<void> {
    for (const tree of this.publisher.trees(key, repos)) {
      const origin = await originUrl(tree.path, tree.repo, 'origin failed');
      if (origin) {
        await this.refusal.guard({ run, repo: tree.repo, repos }, 'branch', async () =>
          this.publisher.pushRef(tree, await this.names.branch(run, tree.repo), null, run, origin, 'branch'),
        );
      }
    }
  }
}
