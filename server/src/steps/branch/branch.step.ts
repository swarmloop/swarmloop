import { isEpic } from '../../contract/steps/subtask';
import { Injectable } from '@nestjs/common';
import { StepKernel } from '../step-kernel';
import { StepName } from '../../contract/steps/steps';
import { checkedRepoNames } from '../../git/repo-names';
import { BaseStep } from '../base-step';
import { StepContext } from '../step-core';
import { BranchCheckout } from '../shared/git-work/branch-checkout';
import { RunNames } from '../shared/reports/run-names';
import { RunAuthor } from '../shared/reports/run-author';
import { readOnce } from '../../core/runtime/concurrency/read-once';
import type { LearnedRules } from '../../git/naming/learned-rules';
import { GitRefusal } from '../shared/git-work/git-refusal';
import { RebasedPublisher } from '../shared/publishing/rebased-publisher';
import type { RunEntity } from '../../history/entities';
import { ARTIFACTS } from '../contract/artifacts';
import type { InputSpec, StepInput, StepResult } from '../contract/step-contract';

const INPUTS = {
  requirements: { artifact: ARTIFACTS.requirements, need: 'run' },
  repos: { artifact: ARTIFACTS.repos, need: 'start' },
  pipelineRef: { artifact: ARTIFACTS.pipelineRef, need: 'optional' },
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
    private readonly author: RunAuthor,
  ) {
    super(kernel);
  }

  protected async work(input: StepInput<typeof INPUTS>, ctx: StepContext): Promise<StepResult> {
    const { run } = ctx.opened;
    const { key } = run;
    // A read-only repository has no branch and no push: it stays detached on main, recorded as read only.
    const named = checkedRepoNames(input.repos ?? []);
    const repos = await this.publisher.written(run, named);
    await this.branches.leaveDetached(
      key,
      named.filter((repo) => !repos.includes(repo)),
    );
    const splits = await this.splits(ctx);
    // The learned rules are read once for the step, and only when a name is stored or a branch is pushed.
    const learned = readOnce(() => this.names.learnedRules(run));
    const lines = await this.names.store(run, repos, splits, learned);
    const branchOf = (repo: string): string => lines.get(repo) ?? '';
    let name = [...new Set(repos.map(branchOf))].join(', ');
    // A run that has committed owns the commits of its branch. Before that, a branch of the same name was left by
    // an earlier run of this key, such as one removed in the panel.
    const committed = input.pipelineRef !== null;
    await ctx.activity(
      `Check out ${name}`,
      async () => {
        for (const repo of repos) {
          await this.branches.checkout(key, repo, branchOf(repo), committed);
        }
      },
      () => `on ${name}`,
    );
    if (splits) {
      await ctx.activity(
        `Push ${name}`,
        () => this.push(key, repos, run, learned),
        () => 'to origin',
      );
      const pushed = await this.names.store(run, repos, splits, learned);
      name = [...new Set(repos.map((repo) => pushed.get(repo) ?? ''))].join(', ');
    }
    return {
      route: { to: 'next' },
      summary: `${ctx.opened.startedAt} branch done\n${name}`,
      outputs: [],
      handoff: `- checked out ${name}\n`,
    };
  }

  /** A run the planner split. Only a run that may split has a `subtasks` document to look for. */
  private async splits(ctx: StepContext): Promise<boolean> {
    return isEpic(ctx.opened.run) && ((await ctx.reread(ARTIFACTS.subtasks))?.length ?? 0) > 0;
  }

  /** The subtasks of a split run start from the feature branch, so it reaches origin before they do. A refused name is answered once. */
  private async push(
    key: string,
    repos: string[],
    run: RunEntity,
    learned: () => Promise<LearnedRules[]>,
  ): Promise<void> {
    // A rule that one repository's refusal learned names the pushes of the repositories after it, so each guard gets the
    // rules the one before it handed back. The rules are read only when a repository has an origin to push to.
    let rules: LearnedRules[] | null = null;
    for (const tree of this.publisher.trees(key, repos)) {
      const origin = await this.publisher.origin(tree);
      if (origin) {
        rules ??= await learned();
        await this.refusal.guard({ run, repo: tree.repo, repos }, 'branch', rules, async (current) => {
          rules = current;
          return this.publisher.pushRef(
            tree,
            await this.names.branch(run, tree.repo),
            null,
            run,
            origin,
            'branch',
            () => this.author.of(run),
          );
        });
      }
    }
  }
}
