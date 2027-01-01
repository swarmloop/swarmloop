import { Injectable } from '@nestjs/common';
import { StepKernel } from '../step-kernel';
import { CheckoutRepository } from '../../history/accounts/checkout.repository';
import { isWaiting } from '../../history/stats/finished';
import { StepName } from '../../contract/steps/steps';
import { OpenedStep } from '../../steps/step-run';
import { SwarmloopError } from '../../core/errors/swarmloop-error';
import { baseBranch } from '../../git/base-ref';
import { commitResult, deliveredResult, undeliveredResult } from './result';
import { unchangedOutcome, type BranchOnOrigin } from './delivered';
import { gitAt, status, Tree } from './git';
import { checkedRepoNames } from '../../git/repo-names';
import { RunStop } from '../../agent/run/stop';
import { assertNotStopped } from '../../agent/run/step-stopped';
import { RunNames } from '../shared/reports/run-names';
import { RebasedPublisher } from '../shared/publishing/rebased-publisher';
import { CommitPublish } from './publish';
import type { StartedAttempt } from '../shared/ci-outage/rerun-jobs';
import { renderStartedAttempts } from '../pipeline/report/report';
import { deliveryEntries } from './delivery';
import { BaseStep } from '../base-step';
import { StepContext } from '../step-core';
import { allowedPaths, parsePaths, PlannedPath, renderPaths } from '../../git/commit-paths';
import { ARTIFACTS } from '../contract/artifacts';
import type { InputSpec, StepInput, StepResult } from '../contract/step-contract';

export const CI_SKIPPED = 'CI skipped: there is no origin to push.';

/** `ci_skip`, `ci_rerun`, `pipeline_ref` and `delivery` are read where the path needs them, so a visit that stops earlier never reads them. */
const INPUTS = {
  requirements: { artifact: ARTIFACTS.requirements, need: 'start' },
  repos: { artifact: ARTIFACTS.repos, need: 'run' },
  commit: { artifact: ARTIFACTS.commit, need: 'optional' },
  ciSkip: { artifact: ARTIFACTS.ciSkip, need: 'optional', late: true },
  ciRerun: { artifact: ARTIFACTS.ciRerun, need: 'optional', late: true },
  pipelineRef: { artifact: ARTIFACTS.pipelineRef, need: 'optional', late: true },
  delivery: { artifact: ARTIFACTS.delivery, need: 'optional', late: true },
} as const satisfies InputSpec;

@Injectable()
export class CommitStep extends BaseStep<typeof INPUTS> {
  readonly name: StepName = 'commit';
  readonly inputs = INPUTS;
  readonly outputs = [ARTIFACTS.commit, ARTIFACTS.pipelineRef, ARTIFACTS.ciSkip, ARTIFACTS.issues, ARTIFACTS.delivery];

  constructor(
    kernel: StepKernel,
    private readonly publisher: RebasedPublisher,
    private readonly runNames: RunNames,
    private readonly runStop: RunStop,
    private readonly commitPublish: CommitPublish,
    private readonly checkouts: CheckoutRepository,
  ) {
    super(kernel);
  }

  protected async work(input: StepInput<typeof INPUTS>, ctx: StepContext): Promise<StepResult> {
    const { opened } = ctx;
    const { key } = opened.run;
    const { requirements } = input;
    if (!requirements?.trim()) {
      throw new SwarmloopError('requirements is missing');
    }
    const named = baseBranch(opened.run.prompt);
    const repos = checkedRepoNames(input.repos);
    const names = await this.publisher.written(opened.run, repos);
    const branch = await this.runNames.branchOf(opened.run, names);
    const label = [...new Set(names.map(branch))].join(', ');
    const trees = this.publisher.trees(key, names);
    await this.assertBranch(trees, branch);
    const phases = await this.flows.activePhases(opened.run.id);
    const stored = input.commit;
    const again = this.resume(opened, stored);
    if (!phases.includes('ci') && !again) {
      const body = await this.preview(trees, branch, named);
      if (body === null) {
        return this.unchanged(ctx, repos, trees, branch, named);
      }
      return commitResult('waiting', `${opened.startedAt} commit waiting\n${body.trimEnd()}`, body);
    }
    const planned = again ? parsePaths(stored ?? '') : await this.plan(trees, []);
    const rerun = planned.length === 0 && (await this.reader.newer(key, ARTIFACTS.ciRerun, ARTIFACTS.commit));
    if (!rerun && planned.length === 0) {
      const nothing = await this.nothingToPublish(ctx, repos, trees, { branch, named, label });
      if (nothing) {
        return nothing;
      }
    }
    assertNotStopped(this.runStop, key);
    const heads: string[] = [];
    const started: StartedAttempt[] = [];
    const learned = await this.runNames.learnedRules(opened.run);
    const message = await this.runNames.commitMessage(opened.run, names[0], learned);
    const pushed = await ctx.activity(
      `Commit ${planned.length} files`,
      () =>
        rerun
          ? this.commitPublish.republish(trees, branch, opened.run, heads, started, ctx, learned)
          : this.commitPublish.publish(
              trees,
              planned,
              (repo, rules) => this.runNames.commitMessage(opened.run, repo, rules),
              opened.run,
              learned,
            ),
      () => message.split('\n')[0],
    );
    const listed = planned.length > 0 ? renderPaths(planned).trimEnd() : '';
    const recordedHeads = heads.length > 0 ? `${heads.join('\n')}\n` : undefined;
    if (!pushed) {
      await ctx.write(ARTIFACTS.ciSkip, `${CI_SKIPPED}\n`);
      await this.recordDelivery(ctx, repos, trees, named);
      const line = listed ? `${opened.startedAt} ${CI_SKIPPED}\n${listed}` : `${opened.startedAt} ${CI_SKIPPED}`;
      return commitResult('ok', line, listed ? `${listed}\n` : undefined);
    }
    const pushedLabel = await this.recordPushed(ctx, trees, names, started);
    await this.recordDelivery(ctx, repos, trees, named);
    const line = listed
      ? `${opened.startedAt} commit done\n${pushedLabel}\n${listed}`
      : `${opened.startedAt} commit done\n${pushedLabel}`;
    return commitResult('ok', line, listed ? `${listed}\n` : recordedHeads);
  }

  /** The result of a pass with nothing to commit or push, or null when there is work left. */
  private async nothingToPublish(
    ctx: StepContext,
    repos: string[],
    trees: Tree[],
    where: { branch: (repo: string) => string; named: string | null; label: string },
  ): Promise<StepResult | null> {
    const { opened } = ctx;
    const { branch, named, label } = where;
    if (!(await this.hasWork(trees, named))) {
      return this.unchanged(ctx, repos, trees, branch, named);
    }
    if (await this.somethingToPush(trees, branch, named)) {
      return null;
    }
    if (!(await this.publishedHead(trees, branch))) {
      return this.unchanged(ctx, repos, trees, branch, named);
    }
    await this.publisher.rememberRefs(opened.run, trees, branch, (body) => ctx.write(ARTIFACTS.pipelineRef, body));
    await this.publisher.stampRefs(opened.run, trees);
    await this.recordDelivery(ctx, repos, trees, named);
    return commitResult('ok', `${opened.startedAt} commit done\n${label}`);
  }

  /**
   * Remembers the refs of a published branch with the attempts a re-run started, clears an earlier CI skip, and returns
   * the branch label of the push.
   */
  private async recordPushed(
    ctx: StepContext,
    trees: Tree[],
    names: string[],
    started: StartedAttempt[],
  ): Promise<string> {
    const { run } = ctx.opened;
    // An answered refusal may have renamed the branch while it was pushed.
    const pushedBranch = await this.runNames.branchOf(run, names);
    const recorded = await this.publisher.rememberRefs(run, trees, pushedBranch, (body) =>
      ctx.write(ARTIFACTS.pipelineRef, `${body}${renderStartedAttempts(started)}`),
    );
    if (recorded) {
      await this.publisher.stampRefs(run, trees);
      const skip = await ctx.reread(ARTIFACTS.ciSkip);
      if (skip?.trim()) {
        await ctx.write(ARTIFACTS.ciSkip, '');
      }
    }
    return [...new Set(names.map(pushedBranch))].join(', ');
  }

  /** The delivery list of this pass: each written repository with work of its own is publishing, the rest were only read. */
  private async recordDelivery(ctx: StepContext, repos: string[], trees: Tree[], named: string | null): Promise<void> {
    await ctx.write(ARTIFACTS.delivery, await deliveryEntries(this.publisher, repos, trees, named));
  }

  /** A failed or still-open commit retries its own path list. Arriving from the previous phase reads the tree again. */
  private resume(opened: OpenedStep, stored: string | null): boolean {
    if (!stored?.trim() || opened.previousStep !== 'commit') {
      return false;
    }
    if (opened.previousStatus === 'failed' || opened.previousStatus === 'running') {
      return true;
    }
    if (opened.previousStatus !== 'waiting') {
      return false;
    }
    const last = [...opened.stats].reverse().find((item) => item.step === 'commit');
    return isWaiting(last?.status) || last?.status === 'failed' || last?.killReason === 'process died';
  }

  private async assertBranch(trees: Tree[], branch: (repo: string) => string): Promise<void> {
    for (const tree of trees) {
      const current = await gitAt(tree, ['branch', '--show-current'], 'branch failed');
      if (current === 'main' || current === 'master') {
        throw new SwarmloopError(`${tree.repo} branch is protected`);
      }
      if (current !== branch(tree.repo)) {
        throw new SwarmloopError(`${tree.repo} branch is missing`);
      }
    }
  }

  /** Nothing to commit is not an error: the task is already delivered, or the run goes back to implement. */
  private async unchanged(
    ctx: StepContext,
    repos: string[],
    trees: Tree[],
    branch: (repo: string) => string,
    named: string | null,
  ): Promise<StepResult> {
    const { opened } = ctx;
    await this.recordDelivery(ctx, repos, trees, named);
    const hosts = await this.publisher.hostsFor(opened.run);
    const branches: BranchOnOrigin[] = [];
    for (const tree of trees) {
      const base =
        (await this.publisher.baseRev(tree, named)) ?? (await gitAt(tree, ['rev-parse', 'HEAD'], 'branch failed'));
      branches.push({ tree, branch: branch(tree.repo), base, hosts, origin: await this.checkouts.originOf(tree.repo) });
    }
    const outcome = await unchangedOutcome(this.kernel.documents, opened.run, branches);
    return 'delivered' in outcome
      ? deliveredResult(opened.startedAt, outcome.delivered)
      : undeliveredResult(opened.startedAt, outcome.issues);
  }

  /** The paths a commit would take, or null when the tree is unchanged. */
  private async preview(trees: Tree[], branch: (repo: string) => string, named: string | null): Promise<string | null> {
    const planned = await this.plan(trees, []);
    if (planned.length > 0) {
      return renderPaths(planned);
    }
    const pending: string[] = [];
    for (const tree of trees) {
      if (await this.ahead(tree, branch(tree.repo), named)) {
        pending.push(tree.repo);
      }
    }
    if (pending.length === 0) {
      return null;
    }
    return `${pending.join('\n')}\n`;
  }

  private async plan(trees: Tree[], denied: string[]): Promise<PlannedPath[]> {
    const planned: PlannedPath[] = [];
    for (const tree of trees) {
      planned.push(...allowedPaths(tree.repo, await status(tree), denied));
    }
    return planned;
  }

  private async ahead(tree: Tree, branch: string, named: string | null): Promise<boolean> {
    const head = await gitAt(tree, ['rev-parse', 'HEAD'], 'branch failed');
    const remote = await this.publisher.optionalRev(tree, `refs/remotes/origin/${branch}`);
    if (remote) {
      return remote !== head;
    }
    return (await this.publisher.baseRev(tree, named)) !== head;
  }

  /** A branch is work only when it has a commit its target does not have. */
  private async hasWork(trees: Tree[], named: string | null): Promise<boolean> {
    for (const tree of trees) {
      if (await this.publisher.hasOwnWork(tree, named)) {
        return true;
      }
    }
    return false;
  }

  private async publishedHead(trees: Tree[], branch: (repo: string) => string): Promise<boolean> {
    for (const tree of trees) {
      if (!(await this.checkouts.originOf(tree.repo))) {
        continue;
      }
      const remote = await this.publisher.optionalRev(tree, `refs/remotes/origin/${branch(tree.repo)}`);
      if (!remote) {
        continue;
      }
      const head = await gitAt(tree, ['rev-parse', 'HEAD'], 'branch failed');
      if (remote === head) {
        return true;
      }
    }
    return false;
  }

  private async somethingToPush(
    trees: Tree[],
    branch: (repo: string) => string,
    named: string | null,
  ): Promise<boolean> {
    for (const tree of trees) {
      if ((await this.checkouts.originOf(tree.repo)) && (await this.ahead(tree, branch(tree.repo), named))) {
        return true;
      }
    }
    return false;
  }
}
