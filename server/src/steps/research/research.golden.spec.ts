import type { SandboxMount } from '../../core/files/sandbox-mount';
import { SwarmloopError } from '../../core/errors/swarmloop-error';
import { StepKernel } from '../step-kernel';
import { result } from '../implement/implement.step.spec-helpers';
import { expectGolden } from '../../testing/step-trace.spec-helpers';
import { resultAnswer } from '../../testing/result-answer';
import { goldenApp } from '../shared/prompts/model-golden.spec-helpers';
import { ResearchStep } from './research.step';
import { storeRun } from '../../testing/store-run.spec-helpers';
import { RepositoryAccess } from '../shared/git-work/repository-access';
import type { BacklogRepository } from '../../history/backlog/backlog.repository';

const KEY = 'PROJ-20';

async function research(agent: jest.Mock, readOnly: string[] = []) {
  const golden = await goldenApp('research-golden', { agent, worktrees: [`${KEY}/billing-api`, `${KEY}/catalog-api`] });
  const seeded = await golden.runs.begin(KEY, 'prepare');
  seeded.status = 'waiting';
  seeded.currentStep = 'research';
  await storeRun(golden.runs, seeded);
  await golden.seedDocuments.putDocument(seeded, 'requirements', '{"prompt":"ship the field"}\n');
  const access = new RepositoryAccess({ readOnlyOfRun: async () => readOnly } as unknown as BacklogRepository);
  const step = new ResearchStep(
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
    access,
  );
  return { golden, step };
}

describe('research step golden traces', () => {
  const scenarios: [string, jest.Mock][] = [
    [
      'ok',
      jest.fn().mockResolvedValue(
        result(
          resultAnswer('Done.', {
            summary: ['looked'],
            questions: [],
            impact: [],
            requirements: [{ id: 'R1', text: 'ship the field' }],
          }),
        ),
      ),
    ],
    [
      'questions-open',
      jest.fn().mockResolvedValue(
        result(
          resultAnswer('Done.', {
            summary: ['looking'],
            questions: ['which field is optional?'],
            impact: [],
            requirements: [{ id: 'R1', text: 'ship the field' }],
          }),
        ),
      ),
    ],
    ['swarmloop-error', jest.fn().mockRejectedValue(new SwarmloopError('agent refused the task'))],
    ['plain-error', jest.fn().mockRejectedValue(new Error('agent crashed'))],
  ];
  it.each(scenarios)('%s', async (name, agent) => {
    const { golden, step } = await research(agent);
    try {
      await step.execute(KEY);
      expectGolden(`research.${name}`, await golden.trace(KEY, 'research'));
    } finally {
      await golden.close();
    }
  });

  it('launches only the read-only repository as a scratch copy', async () => {
    const agent = jest
      .fn()
      .mockResolvedValue(
        result(resultAnswer('Done.', { summary: ['looked'], questions: [], impact: [], requirements: [] })),
      );
    const { golden, step } = await research(agent, ['billing-api']);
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
