import 'reflect-metadata';
import { mkdirSync } from 'fs';
import { join } from 'path';
import type { TestingModule } from '@nestjs/testing';
import type { StepKernel } from '../steps/step-kernel';
import { BaseStep } from '../steps/base-step';
import type { StepContext } from '../steps/step-core';
import type { StepCapabilities, StepResult } from '../steps/contract/step-contract';
import type { Step, StepSnapshot } from '../steps/step';
import type { StepName } from '../contract/steps/steps';
import type { StepOptions } from '../core/errors/pipeline-result';
import type { BacklogTurnResult } from '../agent-result/definitions/backlog-turn';
import type { AddTaskBody } from '../contract/commands/backlog-actions';
import { BlockAgentRunner } from './result-answer';
import { DocumentRepository } from '../history/documents/document.repository';
import { RunRepository } from '../history/runs/run.repository';
import { assignCodeHost, type CodeHostName } from '../integrations/code-host/code-host.registry';

export class ScriptedFakeAgentRunner {
  readonly steps: string[] = [];

  run(step: string): Promise<void> {
    this.steps.push(step);
    return Promise.resolve();
  }
}

/** The host a prepared run takes, as a real prepare takes the host its checkout's origin names. */
const FAKE_HOST_NAME: CodeHostName = 'gitlab';

export class FakeCodeHost {
  open(): Promise<{ url: string }> {
    return Promise.resolve({ url: 'https://code.example/test/merge_requests/1' });
  }
}

export class ScriptedStep extends BaseStep<Record<string, never>> {
  readonly inputs = {};
  readonly outputs = [];
  override readonly usesModel = false;
  override readonly capabilities: StepCapabilities;

  constructor(
    readonly name: StepName,
    kernel: StepKernel,
    private readonly runner: { run(input: { step: string }): Promise<void> },
    private readonly codeHost: FakeCodeHost,
    /** The scripted prepare gives the run the fake host, as the real prepare does for a checkout on that host. */
    private readonly preparesHost = false,
  ) {
    super(kernel);
    this.capabilities = { prompt: name === 'requirements', projects: name === 'prepare' };
  }

  override missingInput(): Promise<null> {
    return Promise.resolve(null);
  }

  protected async work(_input: object, context: StepContext): Promise<StepResult> {
    await this.runner.run({ step: this.name });
    if (this.name === 'merge-request') await this.codeHost.open();
    if (this.name === 'prepare' && this.preparesHost) assignCodeHost(context.opened.run, [FAKE_HOST_NAME], true);
    return { route: { to: 'next' }, summary: `${context.opened.startedAt} complete`, outputs: [] };
  }
}

/**
 * A real step run by the test app: the worktrees it mounts and the requirements the scripted requirements step does
 * not write are seeded when the step is asked for them.
 */
export function seededStep(real: Step, module: TestingModule, root: string): Step {
  const seeded = (key: string): void => {
    mkdirSync(join(root, 'worktrees', key), { recursive: true });
  };
  const withRequirements = async (key: string): Promise<void> => {
    const documents = module.get(DocumentRepository);
    const run = await module.get(RunRepository).findRun(key);
    if (run && (await documents.latestBody(key, 'requirements')) === null) {
      await documents.putDocument(run, 'requirements', '{"prompt":"Ship the field"}\n');
    }
  };
  return Object.create(real, {
    missingInput: {
      value: (key: string, stepOptions: StepOptions) => {
        seeded(key);
        return real.missingInput(key, stepOptions);
      },
    },
    execute: {
      value: async (key: string, stepOptions: StepOptions, snapshot?: StepSnapshot) => {
        seeded(key);
        await withRequirements(key);
        return real.execute(key, stepOptions, snapshot);
      },
    },
  }) as Step;
}

/** What a scripted planner proposes: one milestone with its requirements and tasks. */
interface ScriptedMilestone {
  title: string;
  goal: string;
  requirements: string[];
  tasks: AddTaskBody[];
}

/**
 * A fake agent whose `backlog-plan` turns follow the prompt: the first turn proposes `milestone`, once; a turn that reads
 * a ready milestone accepts it; every other turn does nothing. A resumed chat's prompt holds only what changed, so the
 * proposal is not told apart by the milestone's title.
 */
export function scriptedBacklogTurns(milestone: ScriptedMilestone): BlockAgentRunner {
  const proposal: BacklogTurnResult = {
    say: 'Here is a milestone. Shall I run it?',
    actions: [
      { action: 'proposeMilestone', title: milestone.title, goal: milestone.goal },
      { action: 'addRequirements', milestone: 1, texts: milestone.requirements },
      { action: 'addTasks', tasks: milestone.tasks },
    ],
  };
  const acceptance: BacklogTurnResult = {
    say: 'Every requirement is closed, so the milestone is accepted.',
    actions: [{ action: 'acceptMilestone', milestone: 1, reason: 'every requirement is closed' }],
  };
  let proposed = false;
  return new (class extends BlockAgentRunner {
    override run(input: Parameters<BlockAgentRunner['run']>[0]) {
      if (input.step !== 'backlog-plan') return super.run(input);
      const prompt = input.prompt ?? '';
      let answer: BacklogTurnResult = { say: '', actions: [] };
      if (prompt.includes('milestone ready at')) {
        answer = acceptance;
      } else if (!proposed) {
        proposed = true;
        answer = proposal;
      }
      return new BlockAgentRunner({ 'backlog-plan': [{ block: answer }] }).run(input);
    }
  })();
}
