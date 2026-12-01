import { Inject, Injectable, Optional } from '@nestjs/common';
import type { SandboxMount } from '../../core/files/sandbox-mount';
import { agentFor } from '../../config/agents/agents';
import { StepName } from '../../contract/steps/steps';
import { EnvironmentService } from '../../environment/environment.service';
import { RequiredCheckFailed, RequiredCheckRepeated } from '../../environment/project/environments';
import { checkedRepoNames, mountsForStep } from '../../git/repo-names';
import { FlakyTestRepository } from '../../history/stats/flaky-test.repository';
import { CodeHostRegistry } from '../../integrations/code-host/code-host.registry';
import { EventRepository } from '../../history/documents/event.repository';
import { captureTree } from '../../git/worktree-tree';
import { root } from '../../history/files/run-paths';
import { LIMIT_VISIT } from '../../history/visits/visit.repository';
import type { SampleDraft } from '../../history/visits/visit';
import { BaseStep } from '../base-step';
import { StepContext } from '../step-core';
import { ARTIFACTS } from '../contract/artifacts';
import type { InputSpec, StepInput, StepResult } from '../contract/step-contract';
import { failedCommands } from '../implement/returns/failed-commands';
import { checkRepeatedBlock, checksLine, implementFacts } from '../implement/state/record';
import { recordFlaky } from '../shared/reports/flaky-recorder';
import { RunNames } from '../shared/reports/run-names';
import { issueOf } from '../shared/visits/handoff';
import { originProject } from '../pipeline/report/report';
import { StepKernel } from '../step-kernel';
import { SCREEN_CAPTURE, type ScreenCapture } from '../shared/screens/screen-capture';
import { captureScreens } from './screens-check';

const INPUTS = {
  repos: { artifact: ARTIFACTS.repos, need: 'start' },
} as const satisfies InputSpec;

/** The content tree of each project's worktree, by origin project: what a pipeline commit is compared with later. */
async function checkedTrees(mounts: SandboxMount[]): Promise<Record<string, string>> {
  const trees: Record<string, string> = {};
  for (const mount of mounts) {
    const project = await originProject(mount.hostPath);
    const captured = project ? await captureTree(mount.hostPath) : null;
    if (project && captured) {
      trees[project] = captured.tree;
    }
  }
  return trees;
}

/** The server checks of the project, run after the implementation. A failure returns to implement, as a review does. */
@Injectable()
export class ChecksStep extends BaseStep<typeof INPUTS> {
  readonly name: StepName = 'checks';
  readonly inputs = INPUTS;
  readonly outputs = [ARTIFACTS.issues, ARTIFACTS.flaky, ARTIFACTS.pipelineLog, ARTIFACTS.mergeRequest];

  constructor(
    kernel: StepKernel,
    private readonly environments: EnvironmentService,
    private readonly events: EventRepository,
    private readonly flaky: FlakyTestRepository,
    private readonly registry: CodeHostRegistry,
    private readonly names: RunNames,
    @Optional() @Inject(SCREEN_CAPTURE) private readonly screens?: ScreenCapture,
  ) {
    super(kernel);
  }

  protected async work(input: StepInput<typeof INPUTS>, ctx: StepContext): Promise<StepResult> {
    const { opened } = ctx;
    const { key } = opened.run;
    const mounts = mountsForStep(root(this.config), key, checkedRepoNames(input.repos ?? []), opened.run.targetPath);
    const samples: SampleDraft[] = [];
    const place = {
      run: opened.run,
      key,
      step: this.name,
      mounts,
      runtime: agentFor(this.config.env, opened.run, 'implement').runtime,
      samples,
      attempt: await this.visitNumber(opened.run.id),
    };
    try {
      const named = await failedCommands(this.environments, await ctx.reread(ARTIFACTS.issues), place);
      const result = await ctx.activity('Server checks', () => this.environments.check(place, named), checksLine);
      const checks = checksLine(result);
      if (result.flaky.length > 0) {
        const found = await Promise.all(
          result.flaky.map(async ({ repo, ...pass }) => ({
            ...pass,
            project: repo,
            ref: await this.names.branch(opened.run, repo),
            seed: '',
          })),
        );
        const blocked = await recordFlaky({ flaky: this.flaky }, ctx, found, () => this.registry.hostFor(opened.run));
        if (blocked) {
          return { ...blocked, visit: { samples } };
        }
      }
      if (this.screens) {
        const attempt = opened.run.attemptsChecks + 1;
        await captureScreens(this.screens, { key, prompt: opened.run.prompt, attempt }, mounts);
      }
      return {
        route: { to: 'next' },
        summary: `${opened.startedAt} checks done\n${checks}`,
        outputs: [],
        facts: implementFacts(checks),
        visit: { samples, checkedCommits: await checkedTrees(mounts) },
      };
    } catch (error) {
      if (error instanceof RequiredCheckRepeated) {
        return { ...checkRepeatedBlock(opened.startedAt, this.name, error), visit: { samples } };
      }
      if (error instanceof RequiredCheckFailed) {
        return this.returned(opened, error, samples);
      }
      throw error;
    }
  }

  /** The number this visit gets on the run page: the checks visits before it that were no provider limit, plus one. */
  private async visitNumber(runId: number): Promise<number> {
    const stats = await this.visits.listStats(runId);
    const earlier = stats.filter(
      (stat) =>
        stat.step === this.name && !(stat.status === LIMIT_VISIT.status && stat.killReason === LIMIT_VISIT.killReason),
    );
    return earlier.length + 1;
  }

  /** The failed commands go back to implement as one issue; the `return` notes are stored with the failures. */
  private async returned(
    opened: StepContext['opened'],
    error: RequiredCheckFailed,
    samples: SampleDraft[],
  ): Promise<StepResult> {
    const { run } = opened;
    run.attemptsChecks += 1;
    await this.events.recordLoop(run, 'checks', run.attemptsChecks, 'required checks failed', {
      commands: error.failed.map((failure) => failure.command),
    });
    const body = error.message;
    const issues = [issueOf('checks', 'required checks failed', body, error.failed)];
    return {
      route: { to: 'return', step: 'implement', issues },
      summary: `${opened.startedAt} checks waiting\n${body}`,
      outputs: [{ artifact: ARTIFACTS.issues, value: issues }],
      visit: { samples },
    };
  }
}
