import { SwarmloopError } from '../../core/errors/swarmloop-error';
import type { RepositoryDocs } from '../shared/subtasks/repository-docs';
import { RepositoryAccess } from '../shared/git-work/repository-access';
import type { BacklogRepository } from '../../history/backlog/backlog.repository';
import type { SandboxMount } from '../../core/files/sandbox-mount';
import { StepKernel } from '../step-kernel';
import { result } from '../implement/implement.step.spec-helpers';
import { PLAN_CHANGE, resultAnswer } from '../../testing/result-answer';
import { expectGolden } from '../../testing/step-trace.spec-helpers';
import { goldenApp } from '../shared/prompts/model-golden.spec-helpers';
import { FakeScreenCapture } from '../../testing/fakes/fake-screen-capture';
import { PlanStep } from './plan.step';
import { storeRun } from '../../testing/store-run.spec-helpers';

const KEY = 'PROJ-40';

async function plan(agent: jest.Mock, questions: string, split = false, readOnly: string[] = []) {
  const golden = await goldenApp('plan-golden', {
    agent,
    worktrees: [`${KEY}/billing-api`],
    env: { SPLIT: split ? 'auto' : 'off' },
  });
  const seeded = await golden.runs.begin(KEY, 'plan');
  seeded.status = 'waiting';
  seeded.currentStep = 'plan';
  await storeRun(golden.runs, seeded);
  await golden.seedDocuments.putDocument(seeded, 'requirements', '{"prompt":"ship the field"}\n');
  await golden.seedDocuments.putDocument(seeded, 'repos', 'billing-api\n');
  await golden.seedDocuments.putDocument(seeded, 'questions', questions);
  const step = new PlanStep(
    new StepKernel(
      golden.runs,
      golden.documents,
      golden.visits,
      golden.flows,
      golden.clock,
      golden.config,
      golden.stepEvents,
      golden.runSettings,
    ),
    golden.sandbox,
    golden.door,
    new FakeScreenCapture(golden.config),
    { of: async () => new Map(), ofRun: async () => new Map() } as unknown as RepositoryDocs,
    new RepositoryAccess({ readOnlyOfRun: async () => readOnly } as unknown as BacklogRepository),
  );
  return { golden, step };
}

const splitReply = result(
  resultAnswer('Done.', {
    summary: ['two parts'],
    contract: [{ id: 'item-1', text: 'the column is called `split`', owner: 'a' }],
    tasks: [
      {
        id: 'column',
        title: 'Add the column',
        depends: [],
        files: ['server/src/a.ts'],
        proof: 'a.spec.ts "reads it"',
        description: 'Adds the column.',
        change: PLAN_CHANGE,
      },
      {
        id: 'api',
        title: 'Send it',
        depends: ['column'],
        files: ['server/src/b.ts'],
        proof: 'b.spec.ts "sends it"',
        description: 'Sends it.',
        change: PLAN_CHANGE,
      },
    ],
    change: PLAN_CHANGE,
  }),
);

describe('plan step golden traces', () => {
  const written = result(
    resultAnswer('Done.', {
      summary: ['covers the empty case'],
      plan: ['add the field', 'cover the empty case'],
      change: PLAN_CHANGE,
    }),
  );
  const scenarios: [string, jest.Mock, string][] = [
    ['plan-written', jest.fn().mockResolvedValue(written), ''],
    ['questions-open', jest.fn().mockResolvedValue(written), '- which field is optional?\n'],
    ['swarmloop-error', jest.fn().mockRejectedValue(new SwarmloopError('agent refused the task')), ''],
    ['plain-error', jest.fn().mockRejectedValue(new Error('agent crashed')), ''],
  ];
  it.each(scenarios)('%s', async (name, agent, questions) => {
    const { golden, step } = await plan(agent, questions);
    try {
      await step.execute(KEY);
      expectGolden(`plan.${name}`, await golden.trace(KEY, 'plan'));
    } finally {
      await golden.close();
    }
  });

  it('split on: split-written', async () => {
    const { golden, step } = await plan(jest.fn().mockResolvedValue(splitReply), '', true);
    try {
      await step.execute(KEY);
      expectGolden('plan.split-written', await golden.trace(KEY, 'plan'));
    } finally {
      await golden.close();
    }
  });

  it('sends a plan that names a file of a read-only repository back to the agent with the reason', async () => {
    const naming = result(
      resultAnswer('Done.', {
        summary: ['changes the read-only file'],
        plan: ['change it - files: billing-api/a.ts - proof: a.spec.ts'],
        change: PLAN_CHANGE,
      }),
    );
    const agent = jest.fn().mockResolvedValueOnce(naming).mockResolvedValueOnce(written);
    const { golden, step } = await plan(agent, '', false, ['billing-api']);
    try {
      await step.execute(KEY);
      expect(agent).toHaveBeenCalledTimes(2);
      expect((agent.mock.calls[1][0] as { prompt: string }).prompt).toContain(
        'billing-api/a.ts: the repository billing-api is read only and the file cannot be changed',
      );
    } finally {
      await golden.close();
    }
  });

  it('launches only the read-only repository as a scratch copy', async () => {
    const agent = jest.fn().mockResolvedValue(written);
    const { golden, step } = await plan(agent, '', false, ['billing-api']);
    try {
      await step.execute(KEY);
      const launched = agent.mock.calls[0][0] as { mounts: SandboxMount[] };
      expect(launched.mounts.filter((mount) => mount.scratch).map((mount) => mount.containerPath)).toEqual([
        '/work/billing-api',
      ]);
    } finally {
      await golden.close();
    }
  });
});
