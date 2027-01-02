import { rmSync } from 'fs';
import { StepKernel } from '../step-kernel';
import { RunSettings } from '../../history/accounts/run-settings';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { DataSource } from 'typeorm';
import { AgentDoor } from '../shared/agent-start/agent-door';
import { AppConfig } from '../../config/env/env';
import { StepEventLog } from '../../history/documents/step-event.log';
import { FakeClock } from '../../core/fake-clock.spec-helpers';
import type { PipelineResult, StepOptions } from '../../core/errors/pipeline-result';
import { EnvironmentService } from '../../environment/environment.service';
import { RunNames } from '../shared/reports/run-names';
import { runGit } from '../../git/repo.spec-helpers';
import { CheckoutRepository } from '../../history/accounts/checkout.repository';
import { DocumentRepository } from '../../history/documents/document.repository';
import { FlowRepository } from '../../history/documents/flow.repository';
import { RunRepository } from '../../history/runs/run.repository';
import { VisitRepository } from '../../history/visits/visit.repository';
import { SandboxService } from '../../sandbox/sandbox.service';
import { expectGolden, recordingDocuments, traceRun } from '../../testing/step-trace.spec-helpers';
import { RebasedPublisher } from '../shared/publishing/rebased-publisher';
import { ImplementImproveStep } from './improve.step';
import { GitRulesWriter } from '../shared/git-work/git-rules-writer';
import { RunAuthor } from '../shared/reports/run-author';
import { RepositoryAccess } from '../shared/git-work/repository-access';
import { ImplementStep } from './implement.step';
import { SplitImplementStep } from './split-implement.step';
import { boot, featureTree, seed, writeEnv } from './implement.step.spec-helpers';

export type GoldenApp = Awaited<ReturnType<typeof boot>>;
type App = GoldenApp;

export interface GoldenCase {
  step: 'implement' | 'implement-improve';
  key: string;
  /** Name of the golden file, without the step prefix. */
  scenario: string;
  agent: jest.Mock;
  options?: StepOptions;
  prepare?: (context: { app: App; root: string; worktree: string }) => Promise<void>;
  /** Runs once the step has ended, while the app is still open. */
  after?: (app: App) => Promise<void>;
}

function gitTrace(repo: string): { refs: string[]; subjects: string[] } {
  return {
    refs: runGit(repo, ['for-each-ref', '--format=%(refname)']).split('\n').filter(Boolean),
    subjects: runGit(repo, ['log', '--format=%s']).split('\n').filter(Boolean),
  };
}

/** Runs the real implement or implement-improve step against a fixture repository and compares the whole trace. */
export async function goldenRun(input: GoldenCase): Promise<PipelineResult> {
  const root = await mkdtemp(join(tmpdir(), 'swarmloop-implement-golden-'));
  let app: App | null = null;
  try {
    await writeEnv(root);
    const worktree = featureTree(root, input.key, 'billing-api');
    app = await boot(root, input.agent);
    await seed(app, input.key, 'approve');
    if (input.step === 'implement-improve') {
      const run = (await app.get(RunRepository).findRun(input.key))!;
      await app.get(DocumentRepository).putDocument(run, 'implementation', '- changed the field parser\n');
    }
    await input.prepare?.({ app, root, worktree });
    const documents = recordingDocuments(app.get(DocumentRepository));
    const common = [
      new StepKernel(
        app.get(RunRepository),
        documents,
        app.get(VisitRepository),
        app.get(FlowRepository),
        new FakeClock(),
        app.get(AppConfig),
        app.get(StepEventLog),
        app.get(RunSettings),
      ),
      app.get(SandboxService),
    ] as const;
    const step =
      input.step === 'implement'
        ? new ImplementStep(
            ...common,
            app.get(RebasedPublisher),
            app.get(AgentDoor),
            app.get(EnvironmentService),
            app.get(SplitImplementStep),
            app.get(RunNames),
            app.get(RunAuthor),
            app.get(GitRulesWriter),
            app.get(CheckoutRepository),
            app.get(RepositoryAccess),
          )
        : new ImplementImproveStep(
            ...common,
            app.get(AgentDoor),
            app.get(EnvironmentService),
            app.get(RunNames),
            app.get(GitRulesWriter),
            app.get(RepositoryAccess),
          );
    const result = await step.execute(input.key, input.options ?? {});
    const trace = await traceRun(app.get(DataSource), input.key, { [input.step]: documents.kinds });
    expectGolden(`${input.step}.${input.scenario}`, {
      ...trace,
      result,
      git: { clone: gitTrace(join(root, 'billing-api')), worktree: gitTrace(worktree) },
    });
    await input.after?.(app);
    return result;
  } finally {
    await app?.close();
    rmSync(root, { recursive: true, force: true });
  }
}
