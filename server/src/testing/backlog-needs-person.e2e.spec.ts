import 'reflect-metadata';
import { mkdirSync } from 'fs';
import { join } from 'path';
import { RunAnswersService } from '../api/run-commands/run-answers.service';
import { RunQueriesService } from '../api/run-queries/run-queries.service';
import { agentFor } from '../config/agents/agents';
import { AppConfig } from '../config/env/env';
import { AgentStepRepository } from '../history/visits/agent-step.repository';
import { agentStateDir } from '../sandbox/launch/launch';
import { writeRunState } from '../history/run-state';
import { seedSession } from './memory-agent-steps';
import { storeRun } from './store-run.spec-helpers';
import { BacklogChatService } from '../api/backlogs/backlog-chat.service';
import { BacklogRepository } from '../history/backlog/backlog.repository';
import { RunRepository } from '../history/runs/run.repository';
import { storedState } from '../history/run-state';
import { remoteProject } from '../integrations/code-host/remote-project';
import { BacklogQueries } from '../pipeline/backlog/queries';
import { FAKE_MODEL_KEY } from './env.spec-helpers';
import { createFlowHarness, setOrigin } from './flow-harness';
import { DEFAULT_RESEARCH, BlockAgentRunner } from './result-answer';
import { DocumentRepository } from '../history/documents/document.repository';
import { remember } from './runs.spec-helpers';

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
    await setOrigin(flow.app, 'demo', url);
    remoteProject(url);
    flow.host.defaultBranchPasses();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const backlogs = () => flow.app.app.get(BacklogRepository);

  async function setUp(): Promise<number> {
    const { actions } = flow.backlog();
    await actions.createBacklog(OWNER, { name: BACKLOG, repositories: ['demo'], mergeMode: 'green' });
    await actions.addMilestone(OWNER, BACKLOG, { title: 'Ship the shop', goal: 'Customers can order.' });
    await actions.addTasks(OWNER, BACKLOG, [
      {
        id: 'a',
        title: 'Task a',
        description: 'Do a.',
        repositories: ['demo'],
        files: ['src/a.ts'],
        proof: ['a.spec.ts'],
        milestone: 1,
        depends: [],
      },
    ]);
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
    await flow.app.settled();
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
    await flow.app.settled();

    const run = (await flow.app.app.get(RunRepository).findRun(runKey))!;
    expect(storedState(run)).toMatchObject({ state: 'waiting', reason: { code: 'NEEDS_ANSWERS' } });
    const asked = (await backlogs().events(id, 100)).filter((event) => event.kind === 'run-asks-planner');
    expect(asked).toHaveLength(1);
    expect(asked[0].facts).toMatchObject({ slug: 'a', runKey, questionId: QUESTION });
    expect(asked[0].turn).not.toBeNull();

    // The run is now in the person's phase: one more pass records run-needs-person, which the next turn takes.
    await flow.backlog().scheduler.tick();
    await flow.app.settled();

    const events = (await backlogs().events(id, 100)).filter((event) => event.kind === 'run-needs-person');
    expect(events).toHaveLength(1);
    expect(events[0].facts).toMatchObject({ slug: 'a', runKey });
    expect(events[0].turn).not.toBeNull();
    const chat = await flow.app.app.get(BacklogChatService).chat(BACKLOG);
    expect(chat.lastTurn?.status).toBe('done');
    expect(chat.messages.map((message) => [message.author, message.kind, message.text.includes(QUESTION)])).toEqual([
      ['planner', 'message', true],
      ['planner', 'info', false],
      ['planner', 'message', true],
    ]);
    expect(chat.messages[1].text).toContain('ended without answering');
    const [shown] = (await flow.app.app.get(BacklogQueries).view(BACKLOG, 'all')).tasks;
    expect(shown.run).toMatchObject({ state: 'waiting', stateReason: { code: 'NEEDS_ANSWERS' } });
  });
});

describe('a backlog whose epic holds a question of its part that its planner passes up', () => {
  const PART_QUESTION = 'Which type are the ids?';
  let flow: Awaited<ReturnType<typeof createFlowHarness>>;

  beforeEach(async () => {
    const blocks = new BlockAgentRunner({
      plan: [{ block: { escalate: 'The owner must decide whether the ids are numbers or text.' } }],
      'backlog-plan': [
        { block: { say: `The epic asks: ${PART_QUESTION} Which one is it?`, actions: [] } },
        { block: { say: `The person is asked: ${PART_QUESTION}`, actions: [] } },
      ],
    });
    flow = await createFlowHarness(KEY, { env: { CHECKOUTS_ROOT: '.', ...FAKE_MODEL_KEY }, blocks });
    const url = `file://${join(flow.app.root, 'demo.git')}`;
    await setOrigin(flow.app, 'demo', url);
    remoteProject(url);
    flow.host.defaultBranchPasses();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const get = <T>(token: new (...args: never[]) => T): T => flow.app.app.get(token);

  /** The epic of the backlog's task, at its implement step, with part `a` waiting in research with its question. */
  async function epicWithAskingPart(): Promise<{ epic: string; part: string }> {
    const { actions } = flow.backlog();
    await actions.createBacklog(OWNER, { name: BACKLOG, repositories: ['demo'], mergeMode: 'green' });
    await actions.addMilestone(OWNER, BACKLOG, { title: 'Ship the shop', goal: 'Customers can order.' });
    await actions.addTasks(OWNER, BACKLOG, [
      {
        id: 'a',
        title: 'Task a',
        description: 'Do a.',
        repositories: ['demo'],
        files: ['src/a.ts'],
        proof: ['a.spec.ts'],
        milestone: 1,
        depends: [],
      },
    ]);
    await flow.backlog().scheduler.tick();
    const id = (await get(BacklogRepository).findBacklog(BACKLOG))!.id as number;
    const epicKey = (await get(BacklogRepository).tasks(id))[0].runKey as string;
    const runs = get(RunRepository);
    const documents = get(DocumentRepository);
    const epic = await remember(runs, documents, epicKey, 'implement', 'waiting');
    epic.epicAt = '2026-01-01T00:00:00.000Z';
    epic.projects = 'demo\n';
    await storeRun(runs, epic);
    const plan = { name: 'plan', overview: '', items: ['do it'], decision: 'approve' };
    const requirements = { prompt: 'Ship\n', tickets: [{ key: epicKey, summary: 'Ship' }], plan };
    await documents.putDocument(epic, 'requirements', `${JSON.stringify(requirements)}\n`);
    await documents.putDocument(epic, 'contract', '- api (owner a): the api\n');
    const part = {
      id: 'a',
      title: 'Part a',
      description: 'Do a.',
      depends: [],
      files: ['src/a.ts'],
      proof: 'a.spec.ts',
      status: 'waiting',
    };
    await documents.putDocument(epic, 'subtasks', `${JSON.stringify([part])}\n`);
    const { root } = flow.app;
    mkdirSync(join(root, 'data'), { recursive: true });
    mkdirSync(agentStateDir(root, epicKey, 'plan'), { recursive: true });
    const runtime = agentFor(get(AppConfig).env, epic, 'plan').runtime;
    await seedSession(get(AgentStepRepository), epicKey, 'plan', { chatId: 'chat-1', runtime });
    await flow.app.pipeline.step('implement', epicKey);
    await flow.app.settled();
    const child = (await runs.findRun(`${epicKey}-a`))!;
    await documents.putDocument(child, 'repos', 'demo\n');
    await documents.putDocument(child, 'questions', `- ${PART_QUESTION}\n`);
    writeRunState(child, { status: 'waiting', currentStep: 'research' });
    await storeRun(runs, child);
    await flow.app.pipeline.step('implement', epicKey);
    await flow.app.settled();
    return { epic: epicKey, part: child.key };
  }

  const eventsOf = async (kind: string) => {
    const id = (await get(BacklogRepository).findBacklog(BACKLOG))!.id as number;
    return (await get(BacklogRepository).events(id, 100)).filter((event) => event.kind === kind);
  };

  it('asks the planner of the backlog about the epic only, and records one need of a person for the task of the part', async () => {
    const { epic, part } = await epicWithAskingPart();

    // The epic's planner escalated: the backlog's planner takes the epic's copy once and ends without an answer.
    await flow.backlog().scheduler.tick();
    await flow.app.settled();
    await flow.backlog().scheduler.tick();
    await flow.app.settled();

    // The epic's copy is the one asked of the backlog's planner; the need of a person is recorded on the part's run, once.
    const asked = await eventsOf('run-asks-planner');
    expect(asked.map((event) => (event.facts as { runKey: string }).runKey)).toEqual([epic]);
    const needed = await eventsOf('run-needs-person');
    expect(needed.map((event) => (event.facts as { slug: string; runKey: string }).slug)).toEqual(['a']);
    expect((needed[0].facts as { runKey: string }).runKey).toBe(part);

    // The person's answer closes the question: nothing is open on the epic or the part.
    const [copy] = (await get(RunQueriesService).flow(epic)).items;
    expect(copy.holder).toBeUndefined();
    const before = flow.launched.length;
    await get(RunAnswersService).answers(
      epic,
      { answers: [{ kind: 'question', id: copy.id, body: 'Ids are numbers.' }] },
      'person',
    );
    await flow.app.settled();
    await flow.app.pipeline.step('implement', epic);
    await flow.app.settled();
    expect((await get(RunQueriesService).flow(epic)).items.filter((item) => item.answer === '')).toEqual([]);
    expect(await get(DocumentRepository).latestBody(epic, 'subtask_questions')).toBeFalsy();
    expect(flow.launched.slice(before)).toContain(part);
    expect(await get(DocumentRepository).latestBody(part, 'answers')).toContain(
      'The person answered: Ids are numbers.',
    );
  });
});
