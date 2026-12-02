import 'reflect-metadata';
import { mkdirSync } from 'fs';
import { join } from 'path';
import { CommandService } from '../pipeline/commands/command.service';
import { DocumentRepository } from '../history/documents/document.repository';
import { RunRepository } from '../history/runs/run.repository';
import { storeRun } from './store-run.spec-helpers';
import { BacklogRepository } from '../history/backlog/backlog.repository';
import { FAKE_MODEL_KEY } from './env.spec-helpers';
import { createFlowHarness } from './flow-harness';
import { git } from './runs.spec-helpers';

const KEY = 'b02';
const OWNER = 'owner';
const BACKLOG = 'shop';

const PARTS_LINE = 'If the work splits, the agents that plan, build and review each part:';
const SPLIT_SECTION = '## Split';
const TASKS_FIELD = '- tasks (array of object';

describe('a backlog task offers the planner a split by the server SPLIT', () => {
  let flow: Awaited<ReturnType<typeof createFlowHarness>>;

  afterEach(async () => {
    await flow.app.app.get(CommandService).idle();
    await flow.close();
  });

  /** Adds one task, whose row the task store makes, and starts it through the backlog's own start; returns the plan prompt. */
  async function planPrompt(env: Record<string, string>): Promise<string> {
    flow = await createFlowHarness(KEY, {
      env: { CHECKOUTS_ROOT: '.', ...FAKE_MODEL_KEY, ...env },
      realImplement: false,
      realReview: false,
    });
    git(join(flow.app.root, 'demo'), ['remote', 'set-url', 'origin', `file://${join(flow.app.root, 'demo.git')}`]);
    flow.host.defaultBranchPasses();
    const { actions, scheduler } = flow.backlog();
    await actions.createBacklog(OWNER, { name: BACKLOG, repositories: ['demo'], mergeMode: 'green' });
    await actions.proposeMilestone(OWNER, BACKLOG, { title: 'Ship the shop', goal: 'Customers can order.' });
    await actions.addRequirements(OWNER, BACKLOG, 1, { texts: ['Orders can be placed'] });
    await actions.addTasks(OWNER, BACKLOG, [
      {
        id: 'a',
        title: 'Task a',
        description: 'Do a.',
        repositories: ['demo'],
        files: ['src/a.ts'],
        proof: ['a.spec.ts'],
        milestone: 1,
        covers: ['M1.R1'],
      },
    ]);
    await actions.runMilestone(OWNER, BACKLOG, 1);
    await scheduler.tick();
    await flow.app.app.get(CommandService).idle();
    const backlogs = flow.app.app.get(BacklogRepository);
    const [task] = await backlogs.tasks((await backlogs.findBacklog(BACKLOG))!.id as number);
    expect(task?.runKey).toBeTruthy();
    const key = task?.runKey as string;
    // The scripted steps before the plan leave no documents, so the run is brought to its plan visit as defaults-flow does.
    const runs = flow.app.app.get(RunRepository);
    const documents = flow.app.app.get(DocumentRepository);
    mkdirSync(join(flow.app.root, 'worktrees', key, 'demo'), { recursive: true });
    const run = (await runs.findRun(key))!;
    run.currentStep = 'plan';
    await storeRun(runs, run);
    await documents.putDocument(run, 'requirements', '{"prompt":"Do a."}\n');
    await documents.putDocument(run, 'repos', 'demo\n');
    await flow.app.pipeline.step('plan', key);
    const prompts = flow.app.blocks.prompts.filter((item) => item.step === 'plan');
    expect(prompts).toHaveLength(1);
    return prompts[0].prompt;
  }

  it('gives the plan prompt the parts line, the Split section and the tasks field when SPLIT is auto', async () => {
    const prompt = await planPrompt({});
    expect(prompt).toContain(PARTS_LINE);
    expect(prompt).toContain(SPLIT_SECTION);
    expect(prompt).toContain(TASKS_FIELD);
  });

  it('gives it none of the three when SPLIT is off', async () => {
    const prompt = await planPrompt({ SPLIT: 'off' });
    expect(prompt).not.toContain(PARTS_LINE);
    expect(prompt).not.toContain(SPLIT_SECTION);
    expect(prompt).not.toContain(TASKS_FIELD);
  });
});
