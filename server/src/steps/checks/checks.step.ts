import { Inject, Injectable, Optional } from '@nestjs/common';
import { basename } from 'path';
import type { SandboxMount } from '../../core/files/sandbox-mount';
import { agentFor } from '../../config/agents/agents';
import { StepName } from '../../contract/steps/steps';
import { EnvironmentService } from '../../environment/environment.service';
import { recordReturnTree } from '../../environment/checks/return-tree';
import { RequiredCheckFailed, RequiredCheckRepeated } from '../../environment/project/environments';
import { checkedRepoNames } from '../../git/repo-names';
import { CodeHostRegistry } from '../../integrations/code-host/code-host.registry';
import { EventRepository } from '../../history/documents/event.repository';
import { CheckoutRepository } from '../../history/accounts/checkout.repository';
import { captureTree } from '../../git/worktree-tree';
import { root } from '../../history/files/run-paths';
import type { SampleDraft } from '../../history/visits/visit';
import { WorkPeaks } from '../../history/visits/work-peaks';
import { lateInput } from '../agent-step';
import { BaseStep } from '../base-step';
import { StepContext } from '../step-core';
import { ARTIFACTS } from '../contract/artifacts';
import type { InputSpec, StepInput, StepResult } from '../contract/step-contract';
import { checkRepeatedBlock, checksLine, implementFacts } from '../implement/state/record';
import { BeforeChecksMove } from '../shared/base-moves/before-checks';
import { RepositoryAccess, writtenMounts } from '../shared/git-work/repository-access';
import { FlakyRecorder } from '../shared/reports/flaky-recorder';
import { RunNames } from '../shared/reports/run-names';
import { issueOf, returnNotes } from '../shared/visits/handoff';
import { originProject, type StoredOrigins } from '../pipeline/report/report';
import { StepKernel } from '../step-kernel';
import { SCREEN_CAPTURE, type ScreenCapture } from '../shared/screens/screen-capture';
import { chainLooks, heldFrom, keptLooks, type ApprovedLook } from '../shared/screens/approved-looks';
import { captureScreens, leftOutLines, leftOutPages } from './screens-check';
import { checkLooks } from './looks-check';

const INPUTS = {
  repos: { artifact: ARTIFACTS.repos, need: 'start' },
  checkPages: lateInput(ARTIFACTS.checkPages),
  researchResult: lateInput(ARTIFACTS.researchResult),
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
  readonly outputs = [
    ARTIFACTS.issues,
    ARTIFACTS.return,
    ARTIFACTS.flaky,
    ARTIFACTS.pipelineLog,
    ARTIFACTS.mergeRequest,
  ];

  constructor(
    kernel: StepKernel,
    private readonly environments: EnvironmentService,
    private readonly events: EventRepository,
    private readonly flaky: FlakyRecorder,
    private readonly registry: CodeHostRegistry,
    private readonly names: RunNames,
    private readonly checkouts: CheckoutRepository,
    private readonly beforeChecks: BeforeChecksMove,
    private readonly access: RepositoryAccess,
    @Optional() @Inject(SCREEN_CAPTURE) private readonly screens?: ScreenCapture,
  ) {
    super(kernel);
  }

  protected async work(input: StepInput<typeof INPUTS>, ctx: StepContext): Promise<StepResult> {
    const { opened } = ctx;
    const { key } = opened.run;
    const repos = checkedRepoNames(input.repos ?? []);
    const moved = await this.beforeChecks.check(ctx, repos);
    if (moved) {
      return moved;
    }
    // Every mount goes into the check containers, a read-only copy included, so a check of a written repository can read it.
    // Only the written mounts are judged, recorded and looked at.
    const everyMount = await this.access.mounts(opened.run, root(this.config), key, repos, opened.run.targetPath);
    const mounts = writtenMounts(everyMount);
    const samples: SampleDraft[] = [];
    const peaks = new WorkPeaks();
    const looksDeps = { config: this.config, runs: this.kernel.runs, documents: this.kernel.documents };
    const pages = (await ctx.reread(ARTIFACTS.checkPages)) ?? [];
    const research = await ctx.reread(ARTIFACTS.researchResult);
    const brief = research?.checkPages ?? [];
    // The looks of the chain are read once: the kept ones are held, and the epic's pages a part may leave out come from the rest.
    const chain = await chainLooks(looksDeps, opened.run);
    const pictured = keptLooks(chain.looks, key, brief);
    const inherited = leftOutPages(opened.run, chain.looks, pictured, brief);
    let left: string[] = [];
    // The design-task test is answered once, by the checks, at the trees they capture: the same answer decides the state looks
    // that keep their browser checks' state files, and the looks the screens check holds.
    let held: ApprovedLook[] = [];
    const { run: current } = await this.runSettings.of(opened.run);
    const place = {
      run: opened.run,
      key,
      step: this.name,
      mounts: everyMount,
      runtime: agentFor(this.config.env, current, 'implement').runtime,
      samples,
      peaks,
      attempt: await this.visits.nextAttempt(opened.run.id, this.name),
      stateLooksAt: async (trees: Record<string, string>) => {
        held = await heldFrom(pictured, opened.run, mounts, repos, trees);
        return held.some((look) => look.state !== undefined);
      },
    };
    try {
      const result = await ctx.activity('Server checks', () => this.environments.check(place), checksLine);
      const checks = checksLine(result);
      if (result.flaky.length > 0) {
        const found = await Promise.all(
          result.flaky.map(async ({ repo, ...pass }) => ({
            ...pass,
            project: repo,
            repository: repo,
            ref: await this.names.branch(opened.run, repo),
            seed: '',
          })),
        );
        await this.flaky.record(ctx, found, () => this.registry.hostFor(opened.run));
      }
      if (this.screens) {
        const attempt = opened.run.attemptsChecks + 1;
        const named = pages.length > 0 ? (research?.checkAnswers ?? []) : [];
        const screened = await captureScreens(
          this.screens,
          { key, attempt },
          mounts,
          everyMount,
          result.trees ?? {},
          pages,
          named,
          inherited,
        );
        left = screened.left;
        await checkLooks(
          looksDeps,
          opened.run,
          mounts,
          screened.read,
          { checkFiles: place.attempt, screens: attempt },
          held,
        );
      }
      return {
        route: { to: 'next' },
        summary: [`${opened.startedAt} checks done`, checks, ...leftOutLines(left)].join('\n'),
        outputs: [],
        facts: implementFacts(checks),
        visit: { samples, workPeaks: peaks.list(), checkedCommits: await checkedTrees(mounts, this.checkouts) },
      };
    } catch (error) {
      if (error instanceof RequiredCheckRepeated) {
        await recordReturnTree(this.documents, opened.run, mounts);
        return {
          ...checkRepeatedBlock(opened.startedAt, this.name, error),
          outputs: [{ artifact: ARTIFACTS.return, value: returnNotes([{ source: 'checks', body: error.notes }]).body }],
          visit: { samples, workPeaks: peaks.list() },
        };
      }
      if (error instanceof RequiredCheckFailed) {
        return this.returned(opened, error, { samples, peaks, mounts });
      }
      throw error;
    }
  }

  /** The failed check goes back to implement as one issue, with the tree it judged, whatever failed in it. The step close stores its notes. */
  private async returned(
    opened: StepContext['opened'],
    error: RequiredCheckFailed,
    { samples, peaks, mounts }: { samples: SampleDraft[]; peaks: WorkPeaks; mounts: SandboxMount[] },
  ): Promise<StepResult> {
    const { run } = opened;
    run.attemptsChecks += 1;
    await recordReturnTree(this.documents, run, mounts);
    // The commands the services stopped are not counted or named as the cause: the return says the services instead.
    await this.events.recordLoop(run, 'checks', run.attemptsChecks, 'required checks failed', {
      commands: error.failed.filter((failure) => !failure.services).map((failure) => failure.command),
      ...(error.failed.some((failure) => failure.services) ? { services: true } : {}),
    });
    const body = error.message;
    const issues = [issueOf('checks', 'required checks failed', body, error.failed)];
    return {
      route: { to: 'return', step: 'implement', issues },
      summary: `${opened.startedAt} checks waiting\n${body}`,
      outputs: [{ artifact: ARTIFACTS.issues, value: issues }],
      visit: { samples, workPeaks: peaks.list() },
    };
  }
}
