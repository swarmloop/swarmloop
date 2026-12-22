import { Inject, Injectable, Optional } from '@nestjs/common';
import { basename } from 'path';
import type { SandboxMount } from '../../core/files/sandbox-mount';
import { agentFor } from '../../config/agents/agents';
import { StepName } from '../../contract/steps/steps';
import { EnvironmentService } from '../../environment/environment.service';
import { RequiredCheckFailed, RequiredCheckRepeated } from '../../environment/project/environments';
import { checkedRepoNames, mountsForStep } from '../../git/repo-names';
import { CodeHostRegistry } from '../../integrations/code-host/code-host.registry';
import { EventRepository } from '../../history/documents/event.repository';
import { CheckoutRepository } from '../../history/accounts/checkout.repository';
import { captureTree } from '../../git/worktree-tree';
import { root } from '../../history/files/run-paths';
import type { SampleDraft } from '../../history/visits/visit';
import { lateInput } from '../agent-step';
import { BaseStep } from '../base-step';
import { StepContext } from '../step-core';
import { ARTIFACTS } from '../contract/artifacts';
import type { InputSpec, StepInput, StepResult } from '../contract/step-contract';
import { failedCommands } from '../implement/returns/failed-commands';
import { checkRepeatedBlock, checksLine, implementFacts } from '../implement/state/record';
import { FlakyRecorder } from '../shared/reports/flaky-recorder';
import { RunNames } from '../shared/reports/run-names';
import { issueOf } from '../shared/visits/handoff';
import { originProject, type StoredOrigins } from '../pipeline/report/report';
import { StepKernel } from '../step-kernel';
import { SCREEN_CAPTURE, type ScreenCapture } from '../shared/screens/screen-capture';
import { drawnMockups } from '../shared/screens/drawn-mockups';
import { captureScreens } from './screens-check';
import { picturedPages } from '../shared/screens/approved-looks';
import { checkMockupsFolder } from './mockups-check';
import { checkLooks } from './looks-check';
import type { PlanMockup } from '../../agent-result/definitions/plan/plan';
import type { RunEntity } from '../../history/entities';

const INPUTS = {
  repos: { artifact: ARTIFACTS.repos, need: 'start' },
  checkPages: lateInput(ARTIFACTS.checkPages),
} as const satisfies InputSpec;

/** The content tree of each project's worktree, by origin project: what a pipeline commit is compared with later. */
async function checkedTrees(mounts: SandboxMount[], origins: StoredOrigins): Promise<Record<string, string>> {
  const trees: Record<string, string> = {};
  for (const mount of mounts) {
    const project = await originProject(origins, basename(mount.hostPath));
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
    private readonly flaky: FlakyRecorder,
    private readonly registry: CodeHostRegistry,
    private readonly names: RunNames,
    private readonly checkouts: CheckoutRepository,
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
      attempt: await this.visits.nextAttempt(opened.run.id, this.name),
    };
    try {
      await checkMockupsFolder(
        mounts,
        opened.run.prompt,
        await this.plannedMockups(opened.run),
        await picturedPages(opened.run, {
          config: this.config,
          runs: this.kernel.runs,
          documents: this.kernel.documents,
        }),
      );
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
        await this.flaky.record(ctx, found, () => this.registry.hostFor(opened.run));
      }
      if (this.screens) {
        const attempt = opened.run.attemptsChecks + 1;
        await captureScreens(this.screens, { key, attempt }, mounts, (await ctx.reread(ARTIFACTS.checkPages)) ?? []);
        await checkLooks(
          { config: this.config, runs: this.kernel.runs, documents: this.kernel.documents },
          opened.run,
          mounts,
          { checkFiles: place.attempt, screens: attempt },
        );
      }
      return {
        route: { to: 'next' },
        summary: `${opened.startedAt} checks done\n${checks}`,
        outputs: [],
        facts: implementFacts(checks),
        visit: { samples, checkedCommits: await checkedTrees(mounts, this.checkouts) },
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

  /** The mockups the plans of the run and of its parts drew: the only writes the mockups folder may have. */
  private async plannedMockups(run: RunEntity): Promise<PlanMockup[]> {
    const { documents, runs } = this.kernel;
    const runIds = [run.id, ...(await runs.childLines(run)).map((child) => child.id)];
    return (await Promise.all(runIds.map((id) => drawnMockups(documents, id)))).flat();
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
