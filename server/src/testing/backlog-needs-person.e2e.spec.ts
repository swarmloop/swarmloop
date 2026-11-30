import 'reflect-metadata';
import { join } from 'path';
import { BacklogChatService } from '../api/backlogs/backlog-chat.service';
import { BacklogRepository } from '../history/backlog/backlog.repository';
import { RunRepository } from '../history/runs/run.repository';
import { storedState } from '../history/run-state';
import { remoteProject } from '../integrations/code-host/remote-project';
import { BacklogQueries } from '../pipeline/backlog/queries';
import { BacklogPlanner } from '../pipeline/backlog/planner/backlog-planner';
import { CommandService } from '../pipeline/commands/command.service';
import { FAKE_MODEL_KEY } from './env.spec-helpers';
import { createFlowHarness } from './flow-harness';
import { DEFAULT_RESEARCH, BlockAgentRunner } from './result-answer';
import { DocumentRepository } from '../history/documents/document.repository';
import { git, remember } from './runs.spec-helpers';

const KEY = 'b03';
const OWNER = 'owner';
const BACKLOG = 'shop';
const QUESTION = 'Which field is optional?';

describe('a backlog whose run waits for a person', () => {
  let flow: Awaited<ReturnType<typeof createFlowHarness>>;

  beforeEach(async () => {
    const blocks = new BlockAgentRunner({
      research: [{ block: { ...DEFAULT_RESEARCH, questions: [QUESTION] } }],
      'backlog-plan': [
        { block: { say: `The run asks: ${QUESTION} Which one is it?`, actions: [] } },
        { block: { say: `The person is asked: ${QUESTION}`, actions: [] } },
      ],
    });
    flow = await createFlowHarness(KEY, {
      env: { CHECKOUTS_ROOT: '.', ...FAKE_MODEL_KEY },
      realImplement: false,
      realReview: false,
      blocks,
    });
    // The origin is an url, so the backlog layer reads a project from it.
    const url = `file://${join(flow.app.root, 'demo.git')}`;
    git(join(flow.app.root, 'demo'), ['remote', 'set-url', 'origin', url]);
    remoteProject(url);
    flow.host.defaultBranchPasses();
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await flow.app.app.get(CommandService).idle();
    await flow.close();
  });

  const backlogs = () => flow.app.app.get(BacklogRepository);

  async function setUp(): Promise<number> {
    const { actions } = flow.backlog();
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
        depends: [],
      },
    ]);
    await actions.runMilestone(OWNER, BACKLOG, 1);
    return (await backlogs().findBacklog(BACKLOG))!.id as number;
  }

  /** The run the scheduler started goes through research, which asks its question, and waits there. */
  async function untilAsked(id: number): Promise<string> {
    await flow.backlog().scheduler.tick();
    const runKey = (await backlogs().tasks(id))[0].runKey as string;
    const { app } = flow.app;
    // The spec drives research without prepare, so the run holds no project to find a worktree for.
    await app.get(RunRepository).change(runKey, (row) => {
      row.projects = null;
    });
    await remember(app.get(RunRepository), app.get(DocumentRepository), runKey, 'research', 'waiting');
    await flow.app.pipeline.step('research', runKey);
    await flow.app.pipeline.whenIdle(runKey);
    await flow.tick();
    const run = (await app.get(RunRepository).findRun(runKey))!;
    expect([run.currentStep, run.status]).toEqual(['research', 'waiting']);
    return runKey;
  }

  it('records run-needs-person within one pass and wakes the planner, which asks the person', async () => {
    const id = await setUp();
    const runKey = await untilAsked(id);

    // The first turn takes the question as an event of its own and ends without answering it: its end passes it on.
    await flow.backlog().scheduler.tick();
    await flow.app.app.get(BacklogPlanner).whenIdle();

    const run = (await flow.app.app.get(RunRepository).findRun(runKey))!;
    expect(storedState(run)).toMatchObject({ state: 'waiting', reason: { code: 'NEEDS_ANSWERS' } });
    const asked = (await backlogs().events(id, 100)).filter((event) => event.kind === 'run-asks-planner');
    expect(asked).toHaveLength(1);
    expect(asked[0].facts).toMatchObject({ slug: 'a', runKey, questionId: QUESTION });
    expect(asked[0].turn).not.toBeNull();

    // The run is now in the person's phase: one more pass records run-needs-person, which the next turn takes.
    await flow.backlog().scheduler.tick();
    await flow.app.app.get(BacklogPlanner).whenIdle();

    const events = (await backlogs().events(id, 100)).filter((event) => event.kind === 'run-needs-person');
    expect(events).toHaveLength(1);
    expect(events[0].facts).toMatchObject({ slug: 'a', runKey });
    expect(events[0].turn).not.toBeNull();
    const chat = await flow.app.app.get(BacklogChatService).chat(BACKLOG);
    expect(chat.turns.map((turn) => turn.status)).toEqual(['done', 'done']);
    expect(chat.messages.map((message) => [message.author, message.kind, message.text.includes(QUESTION)])).toEqual([
      ['planner', 'message', true],
      ['planner', 'info', false],
      ['planner', 'message', true],
    ]);
    expect(chat.messages[1].text).toContain('ended without answering');
    const [shown] = (await flow.app.app.get(BacklogQueries).view(BACKLOG)).tasks;
    expect(shown.run).toMatchObject({ state: 'waiting', stateReason: { code: 'NEEDS_ANSWERS' } });
  });
});
