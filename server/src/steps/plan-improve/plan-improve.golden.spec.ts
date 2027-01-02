import { SwarmloopError } from '../../core/errors/swarmloop-error';
import type { RepositoryDocs } from '../shared/subtasks/repository-docs';
import { RepositoryAccess } from '../shared/git-work/repository-access';
import type { BacklogRepository } from '../../history/backlog/backlog.repository';
import type { SandboxMount } from '../../core/files/sandbox-mount';
import { StepKernel } from '../step-kernel';
import { result } from '../implement/implement.step.spec-helpers';
import { PLAN_CHANGE, resultAnswer } from '../../testing/result-answer';
import { expectGolden } from '../../testing/step-trace.spec-helpers';
import type { Subtask } from '../../contract/steps/subtask';
import { withPlan } from '../plan/record';
import { goldenApp } from '../shared/prompts/model-golden.spec-helpers';
import { PlanImproveStep } from './plan-improve.step';
import { storeRun } from '../../testing/store-run.spec-helpers';

const KEY = 'PROJ-50';

const SPLIT_TASKS = [
  taskOf('column', 'Add the column', 'none', 'server/src/history/migrations/index.ts'),
  taskOf('index', 'Add the index', 'none', 'server/src/history/migrations/index.ts'),
];

function taskOf(id: string, title: string, depends: string, file: string): Subtask {
  return {
    id,
    title,
    description: `${title}.`,
    depends: depends === 'none' ? [] : [depends],
    files: [file],
    proof: `${id}.spec.ts`,
    status: 'pending',
  };
}

const splitAnswer = (tasks: Subtask[]): string =>
  resultAnswer('Done.', {
    summary: ['checked'],
    contract: [{ id: 'item-1', text: 'the column is called `split`', owner: 'a' }],
    tasks: tasks.map(({ status: _status, ...task }) => ({ ...task, change: PLAN_CHANGE })),
    change: PLAN_CHANGE,
  });

async function improve(agent: jest.Mock, tasks: Subtask[] = [], readOnly: string[] = []) {
  const golden = await goldenApp('plan-improve-golden', {
    agent,
    worktrees: [`${KEY}/billing-api`],
    env: { SPLIT: tasks.length > 0 ? 'auto' : 'off' },
  });
  const seeded = await golden.runs.begin(KEY, 'plan-improve');
  seeded.status = 'waiting';
  seeded.currentStep = 'plan-improve';
  await storeRun(golden.runs, seeded);
  const unreviewed = { name: '', overview: '', items: ['add the field'], decision: null };
  await golden.seedDocuments.putDocument(seeded, 'requirements', withPlan('{"prompt":"ship the field"}\n', unreviewed));
  await golden.seedDocuments.putDocument(seeded, 'repos', 'billing-api\n');
  if (tasks.length > 0) {
    await golden.seedDocuments.putDocument(seeded, 'subtasks', `${JSON.stringify(tasks)}\n`);
    await golden.seedDocuments.putDocument(seeded, 'contract', '- the column is called `split`\n');
  }
  const step = new PlanImproveStep(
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
    { of: async () => new Map(), ofRun: async () => new Map() } as unknown as RepositoryDocs,
    new RepositoryAccess({ readOnlyOfRun: async () => readOnly } as unknown as BacklogRepository),
  );
  return { golden, step };
}

describe('plan-improve step golden traces', () => {
  const scenarios: [string, jest.Mock][] = [
    [
      'ok',
      jest.fn().mockResolvedValue(
        result(
          resultAnswer('Done.', {
            summary: ['why'],
            plan: ['add the field', 'cover the empty case'],
            change: PLAN_CHANGE,
          }),
        ),
      ),
    ],
    ['swarmloop-error', jest.fn().mockRejectedValue(new SwarmloopError('agent refused the task'))],
    ['plain-error', jest.fn().mockRejectedValue(new Error('agent crashed'))],
  ];
  it.each(scenarios)('%s', async (name, agent) => {
    const { golden, step } = await improve(agent);
    try {
      await step.execute(KEY);
      expectGolden(`plan-improve.${name}`, await golden.trace(KEY, 'plan-improve'));
    } finally {
      await golden.close();
    }
  });

  const splitScenarios: [string, Subtask[], Subtask[]][] = [
    ['split-ok', [SPLIT_TASKS[0], { ...SPLIT_TASKS[1], files: ['server/src/b.ts'] }], []],
    ['split-shared-file', SPLIT_TASKS, [SPLIT_TASKS[0], { ...SPLIT_TASKS[1], depends: ['column'] }]],
    [
      'split-parallel-file',
      [SPLIT_TASKS[0], { ...SPLIT_TASKS[1], files: ['server/src/a.ts'] }],
      [
        { ...SPLIT_TASKS[0], files: ['server/src/a.ts'] },
        { ...SPLIT_TASKS[1], files: ['server/src/a.ts'], depends: ['column'] },
      ],
    ],
  ];
  it.each(splitScenarios)('split on: %s', async (name, seeded, returned) => {
    const answer = splitAnswer(returned.length > 0 ? returned : seeded);
    const { golden, step } = await improve(jest.fn().mockResolvedValue(result(answer)), seeded);
    try {
      await step.execute(KEY);
      expectGolden(`plan-improve.${name}`, await golden.trace(KEY, 'plan-improve'));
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
    const ok = result(resultAnswer('Done.', { summary: ['why'], plan: ['add the field'], change: PLAN_CHANGE }));
    const agent = jest.fn().mockResolvedValueOnce(naming).mockResolvedValueOnce(ok);
    const { golden, step } = await improve(agent, [], ['billing-api']);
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
    const agent = jest.fn().mockRejectedValue(new SwarmloopError('agent refused the task'));
    const { golden, step } = await improve(agent, [], ['billing-api']);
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
