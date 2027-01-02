import { mkdirSync } from 'fs';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import type { AgentRunInput } from '../../agent/run/runner';
import type { StoredAgents } from '../../contract/api';
import { UserSettingRepository } from '../../history/accounts/user-setting.repository';
import { DocumentRepository } from '../../history/documents/document.repository';
import { RunRepository } from '../../history/runs/run.repository';
import { PipelineService } from '../../pipeline/pipeline.service';
import { storeRun } from '../../testing/store-run.spec-helpers';
import { boot, planBlock, questionsBlock, result, runSplit, seed, writeChat, writeEnv } from './plan.step.spec-helpers';

const AGENTS: StoredAgents = {
  main: {
    plan: [{ runtime: 'cursor', model: 'main-plan' }],
    implement: [{ runtime: 'cursor', model: 'main-build' }],
    review: [{ runtime: 'cursor', model: 'main-review' }],
  },
  subtask: {
    plan: [{ runtime: 'cursor', model: 'part-plan' }],
    implement: [{ runtime: 'cursor', model: 'part-build' }],
    review: [{ runtime: 'cursor', model: 'part-review' }],
  },
};

const MAIN_LINE =
  'The agents that plan, build and review this work: plan cursor main-plan, implement cursor main-build, review cursor main-review.';
const PART_LINE =
  'If the work splits, the agents that plan, build and review each part: plan cursor part-plan, implement cursor part-build, review cursor part-review.';
const PART_OWN_LINE =
  'The agents that plan, build and review this work: plan cursor part-plan, implement cursor part-build, review cursor part-review.';

describe('plan step agents', () => {
  // The lists are the starter's saved ones; every run here also carries an older copy that no launch reads.
  it('names only its own tier for a run that may not split, and plans on the first stored plan agent', async () => {
    const { input } = await runSplit('PROJ-70', planBlock(['x']), { split: false, agents: AGENTS });
    expect(input.prompt).toContain(`\nAgents:\n${MAIN_LINE}\n`);
    expect(input.prompt).not.toContain('part-plan');
    expect(input.model).toBe('main-plan');
  });

  it('names its own tier and the subtask tier for a run that may split', async () => {
    const { input } = await runSplit('PROJ-71', planBlock(['x']), { agents: AGENTS });
    expect(input.prompt).toContain(`\nAgents:\n${MAIN_LINE}\n${PART_LINE}`);
    expect(input.model).toBe('main-plan');
  });

  it('names the subtask-tier agents for a subtask, which plans on them', async () => {
    const { input } = await runSplit('PROJ-72-t1', planBlock(['x']), { subtask: true, agents: AGENTS });
    expect(input.prompt).toContain(`\nAgents:\n${PART_OWN_LINE}`);
    expect(input.prompt).not.toContain('main-plan');
    expect(input.model).toBe('part-plan');
  });

  it('names the agents again in the follow-up of a plan that goes on in its chat', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-plan-agents-'));
    await writeEnv(root, undefined, 'auto');
    mkdirSync(join(root, 'worktrees', 'PROJ-73', 'billing-api'), { recursive: true });
    const agent = jest
      .fn()
      .mockResolvedValueOnce(result(questionsBlock(['which column type?'])))
      .mockResolvedValue(result(planBlock(['add the field'])));
    const app = await boot(root, agent);
    try {
      await writeChat(app, root, 'PROJ-73');
      await seed(app, 'PROJ-73', '');
      const runs = app.get(RunRepository);
      await app.get(UserSettingRepository).save('ann', { agents: AGENTS });
      await storeRun(runs, {
        ...(await runs.findRun('PROJ-73'))!,
        startedBy: 'ann',
        agents: { main: { plan: [{ runtime: 'cursor', model: 'old-plan' }] } },
      });
      await app.get(PipelineService).step('plan', 'PROJ-73');
      const run = await runs.findRun('PROJ-73');
      await app.get(DocumentRepository).putDocument(run!, 'answers', 'question: which column type?\nanswer: text\n');
      await app.get(PipelineService).step('plan', 'PROJ-73');
      const second = agent.mock.calls[1]?.[0] as AgentRunInput;
      expect(second.prompt).toContain('End your final message with exactly one result block');
      expect(second.prompt).not.toContain('\nRequirements:\n');
      expect(second.prompt).not.toContain('# Plan');
      expect(second.prompt).toContain(`\nAgents:\n${MAIN_LINE}\n${PART_LINE}`);
      expect(second.model).toBe('main-plan');
    } finally {
      await app.close();
    }
  });
});
