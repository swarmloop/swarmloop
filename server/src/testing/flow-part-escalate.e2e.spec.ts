import { seedSession } from './memory-agent-steps';
import { AgentStepRepository } from '../history/visits/agent-step.repository';
import 'reflect-metadata';
import { storeRun } from './store-run.spec-helpers';
import { mkdirSync } from 'fs';
import { join } from 'path';
import { agentFor } from '../config/agents/agents';
import { AppConfig } from '../config/env/env';
import { agentStateDir } from '../sandbox/launch/launch';
import { RunQueriesService } from '../api/run-queries/run-queries.service';
import { readPlanChat } from '../contract/backlog/plan-chat';
import type { Subtask } from '../contract/steps/subtask';
import { BacklogRepository } from '../history/backlog/backlog.repository';
import { DocumentRepository } from '../history/documents/document.repository';
import { RunRepository } from '../history/runs/run.repository';
import { storedState, writeRunState } from '../history/run-state';
import { remoteProject } from '../integrations/code-host/remote-project';
import { FAKE_MODEL_KEY } from './env.spec-helpers';
import { assertInvariants } from './flow-invariants';
import { createFlowHarness } from './flow-harness';
import { BlockAgentRunner, type ScriptedAnswer } from './result-answer';
import { git, save } from './runs.spec-helpers';
import { RunAnswersService } from '../api/run-commands/run-answers.service';
import { driveParts } from './flow-epic-main.spec-helpers';
import { PlanChatStore } from '../history/backlog/plan-chat.store';
import { gate } from '../core/runtime/background-work.spec-helpers';

const KEY = 'PROJ-490';
const OWNER = 'owner';
const BACKLOG = 'shop';
const QUESTION = 'Which type are the ids?';
const WORDS = 'The owner must decide whether the ids are numbers or text.';

const requirements = `${JSON.stringify({
  prompt: 'Ship the field\n',
  tickets: [{ key: KEY, summary: 'Ship the field' }],
  plan: { name: 'plan', overview: '', items: ['do it'], decision: 'approve' },
})}\n`;

const part = (id: string): Subtask => ({
  id,
  title: `Task ${id}`,
  description: `Do ${id}.`,
  depends: [],
  files: [`src/${id}.ts`],
  proof: `${id}.spec.ts`,
  status: 'waiting',
});

/** The backlog planner's turn: its actions are filled in once the question of the epic is known. */
function turnOf(say: string): { block: { say: string; actions: unknown[] } } {
  return { block: { say, actions: [] } };
}

describe('the planner of an epic escalates the question of a part', () => {
  let flow: Awaited<ReturnType<typeof createFlowHarness>>;
  let blocks: BlockAgentRunner;

  async function boot(epicPlanner: ScriptedAnswer[], backlogPlanner: ScriptedAnswer[] = []): Promise<void> {
    blocks = new BlockAgentRunner({ plan: epicPlanner, 'backlog-plan': backlogPlanner });
    flow = await createFlowHarness(KEY, { env: { CHECKOUTS_ROOT: '.', ...FAKE_MODEL_KEY }, blocks });
    flow.fastWaits();
    const url = `file://${join(flow.app.root, 'demo.git')}`;
    git(join(flow.app.root, 'demo'), ['remote', 'set-url', 'origin', url]);
    remoteProject(url);
    flow.host.defaultBranchPasses();
  }

  afterEach(async () => {
    jest.restoreAllMocks();
    if (!flow) return;
    await flow.app.settled();
    await assertInvariants(flow.app);
  });

  const get = <T>(token: new (...args: never[]) => T): T => flow.app.app.get(token);
  const documents = () => get(DocumentRepository);

  /** A backlog whose one task is the epic, as a start of the backlog left it. */
  async function seedBacklog(): Promise<void> {
    flow.backlog();
    const backlogs = get(BacklogRepository);
    const at = new Date(flow.app.clock.now()).toISOString();
    const backlog = await backlogs.saveBacklog({
      name: BACKLOG,
      owner: OWNER,
      repositories: ['demo'],
      mergeMode: 'green',
      paused: false,
      createdAt: at,
    });
    const milestone = await backlogs.saveMilestone({
      backlogId: backlog.id as number,
      number: 1,
      title: 'M1',
      goal: '',
      status: 'active',
      createdAt: at,
    });
    await backlogs.saveTask({
      backlogId: backlog.id as number,
      milestoneId: milestone.id as number,
      slug: 'epic',
      title: 'The epic',
      description: 'Ship the field',
      repositories: ['demo'],
      depends: [],
      files: [],
      proof: [],
      attachments: [],
      manual: false,
      fixesMain: null,
      tunesChecks: null,
      status: 'waiting',
      runKey: KEY,
      note: '',
      runNow: false,
      mergeOk: false,
      merged: {},
      madeBy: 'person',
      position: 1,
      createdAt: at,
    });
  }

  /** The epic of a backlog task, with one part that waits in research with its question. */
  async function epicWithAskingPart(): Promise<string> {
    const epic = await save(get(RunRepository), KEY, 'implement', 'waiting');
    epic.epicAt = '2026-01-01T00:00:00.000Z';
    epic.projects = 'demo\n';
    await storeRun(get(RunRepository), epic);
    await documents().putDocument(epic, 'requirements', requirements);
    await documents().putDocument(epic, 'repos', 'demo\n');
    await documents().putDocument(epic, 'contract', '- api (owner a): the api\n');
    await documents().putDocument(epic, 'subtasks', `${JSON.stringify([part('a')])}\n`);
    // The planner of the epic has a chat the visits of its parts' questions resume.
    const { root } = flow.app;
    mkdirSync(join(root, 'data'), { recursive: true });
    mkdirSync(agentStateDir(root, KEY, 'plan'), { recursive: true });
    const runtime = agentFor(get(AppConfig).env, epic, 'plan').runtime;
    await seedSession(get(AgentStepRepository), KEY, 'plan', { chatId: 'chat-1', runtime });
    await seedBacklog();
    await epicPass();
    const child = (await get(RunRepository).findRun(`${KEY}-a`))!;
    await documents().putDocument(child, 'repos', 'demo\n');
    await documents().putDocument(child, 'questions', `- ${QUESTION}\n`);
    writeRunState(child, { status: 'waiting', currentStep: 'research' });
    await storeRun(get(RunRepository), child);
    return child.key;
  }

  async function epicPass(): Promise<void> {
    await flow.app.pipeline.step('implement', KEY);
    await flow.app.settled();
  }

  const state = async () => storedState((await get(RunRepository).findRun(KEY))!);
  const items = async () => (await get(RunQueriesService).flow(KEY)).items;
  const chatOf = async () => readPlanChat(await documents().latestBody(KEY, 'plan_chat')).entries;

  it('holds the question with the planner words at the backlog planner, whose answer reaches the part', async () => {
    const backlog = turnOf('I decided for the owner.');
    await boot([{ block: { escalate: WORDS } }], [backlog]);
    const child = await epicWithAskingPart();

    await epicPass();

    // The part's question holds only the part; the epic's pass goes on, and the planner is still asked.
    expect((await state()).reason?.code).toBe('SUBTASKS_RUNNING');
    expect(storedState((await get(RunRepository).findRun(child))!).reason?.code).toBe('ASKS_PLANNER');
    const [held] = await items();
    expect(held).toMatchObject({ holder: 'backlog' });
    expect(await seen(child)).toMatchObject({
      sentence: "The backlog's planner has the open questions. You can still answer them here.",
      part: ['backlog'],
      note: "a asks the backlog's planner",
    });
    expect(held.id).toContain(`Subtask a asks: - ${QUESTION}`);
    expect(held.id).toContain(WORDS);
    const chat = await chatOf();
    expect(chat.filter((entry) => entry.kind === 'escalation').map((entry) => entry.text)).toEqual([WORDS]);
    expect(chat.filter((entry) => entry.key.startsWith('decision-'))).toEqual([]);
    expect(await documents().latestBody(child, 'answers')).toBeNull();

    backlog.block.actions.push({
      action: 'answerRun',
      run: KEY,
      answers: [{ kind: 'question', id: held.id, body: 'Ids are numbers.' }],
      source: 'planner',
      reason: 'The requirements name numeric ids.',
    });
    const before = flow.launched.length;
    await flow.backlog().scheduler.tick();
    await flow.app.settled();
    await epicPass();

    expect(await documents().latestBody(child, 'answers')).toContain('answer: The planner decided: Ids are numbers.');
    // The answer started the part once.
    expect(flow.launched.slice(before)).toEqual([child]);
    await expectNothingOpen(child);
  });

  /** What each page says of part `a` now: its sentence, its question entries, the epic's note and the epic's copies. */
  async function seen(child: string) {
    const part = await get(RunQueriesService).flow(child);
    const epic = await get(RunQueriesService).flow(KEY);
    return {
      sentence: part.sentence,
      actions: part.actions,
      stored: part.stateReason?.code,
      part: part.items.map((item) => item.holder ?? 'person'),
      note: epic.tasks?.find((task) => task.id === 'a')?.note,
      copies: epic.items.map((item) => item.holder ?? 'person'),
    };
  }

  /** The backlog's events that name `runKey`, by kind. */
  async function eventsOf(kind: string, runKey: string) {
    const backlog = (await get(BacklogRepository).findBacklog(BACKLOG))!;
    const events = await get(BacklogRepository).events(backlog.id as number, 100);
    return events.filter((event) => event.kind === kind && (event.facts as { runKey?: string }).runKey === runKey);
  }

  const askedWith = (step: string, text: string) =>
    blocks.prompts.filter((launch) => launch.step === step && launch.prompt.includes(text));

  /** No question or copy is open on the epic or the part, and the record of what went up holds no entry. */
  async function expectNothingOpen(child: string): Promise<void> {
    expect(await items()).toEqual([]);
    expect((await get(RunQueriesService).flow(child)).items.filter((item) => item.answer === '')).toEqual([]);
    for (const key of [KEY, child]) {
      expect(await documents().latestBody(key, 'subtask_questions')).toBeFalsy();
      expect(JSON.parse((await documents().latestBody(key, 'question_record')) ?? '[]')).toEqual([]);
    }
    expect(await get(PlanChatStore).pendingEscalations(KEY)).toEqual([]);
  }

  /** The part waits for no planner and no person. */
  async function expectNotWaiting(child: string): Promise<void> {
    const code = storedState((await get(RunRepository).findRun(child))!).reason?.code;
    expect(code).not.toBe('ASKS_PLANNER');
    expect(code).not.toBe('NEEDS_ANSWERS');
  }

  it('walks a part question up to the person and down: each planner is asked once, and every page names who holds it', async () => {
    const backlogTurn = turnOf('Passing it on.');
    await boot([{ block: { escalate: WORDS } }], [backlogTurn]);
    driveParts(flow);
    const child = await epicWithAskingPart();

    // The epic's planner holds the question while its visit runs.
    const visit = gate();
    const reached = gate();
    const run = blocks.run.bind(blocks);
    jest.spyOn(blocks, 'run').mockImplementation(async (input) => {
      if (input.step === 'plan') {
        reached.open();
        await visit.passed;
      }
      return run(input);
    });
    const pass = epicPass();
    await reached.passed;
    const atEpic = await seen(child);
    expect(atEpic).toMatchObject({
      sentence: "The epic's planner has the open questions. You can still answer them here.",
      stored: 'ASKS_PLANNER',
      part: ['epic'],
      note: "a asks the planner of the parent: waiting for the epic's planner",
      copies: [],
    });
    expect(await eventsOf('run-asks-planner', child)).toEqual([]);
    visit.open();
    await pass;

    // The epic's planner escalated: the backlog's planner holds the epic's copy, and the part names it.
    const atBacklog = await seen(child);
    expect(atBacklog).toMatchObject({
      sentence: "The backlog's planner has the open questions. You can still answer them here.",
      stored: 'ASKS_PLANNER',
      part: ['backlog'],
      note: "a asks the backlog's planner",
      copies: ['backlog'],
    });
    expect(atBacklog.actions).toEqual(atEpic.actions);
    const [copy] = await items();
    backlogTurn.block.actions.push({
      action: 'passQuestion',
      run: KEY,
      question: copy.id,
      reason: 'The owner decides.',
    });
    await flow.backlog().scheduler.tick();
    await flow.app.settled();

    // The backlog's planner passed it on: the person holds it, on the part and on the epic.
    const atPerson = await seen(child);
    expect(atPerson).toMatchObject({
      sentence: 'Answer the open questions before the run continues.',
      stored: 'NEEDS_ANSWERS',
      part: ['person'],
      note: 'a waits for a person',
      copies: ['person'],
    });
    expect(atPerson.actions).toContain('answer');
    expect(await items()).toHaveLength(1);

    await get(RunAnswersService).answers(
      KEY,
      { answers: [{ kind: 'question', id: copy.id, body: 'Ids are numbers.' }] },
      'person',
    );
    await flow.app.settled();
    await epicPass();
    await flow.app.settled();

    // The part went on with the person's answer, and each was asked once.
    expect(await documents().latestBody(child, 'answers')).toBe(
      `question: ${QUESTION}\nanswer: The person answered: Ids are numbers.\n`,
    );
    expect(askedWith('research', 'The person answered: Ids are numbers.')).toHaveLength(1);
    expect(askedWith('plan', QUESTION)).toHaveLength(1);
    expect(askedWith('backlog-plan', QUESTION)).toHaveLength(1);
    expect(await eventsOf('run-asks-planner', KEY)).toHaveLength(1);
    expect(await eventsOf('run-asks-planner', child)).toEqual([]);

    // Nothing is left open, no copy and no entry of the record, and no run waits for a stored answer.
    await expectNothingOpen(child);
    await expectNotWaiting(child);
    await epicPass();
    const after = await seen(child);
    expect(after.sentence).not.toMatch(/planner|answer the open questions/i);
    expect(after.note ?? '').not.toMatch(/planner|person/);
    expect(after.part).toEqual([]);
    expect(after.copies).toEqual([]);
  });

  it('goes on as before with an answer that has a decision and no escalation', async () => {
    await boot([{ block: { decision: 'Ids are numbers.' } }]);
    const child = await epicWithAskingPart();

    const before = flow.launched.length;
    await epicPass();

    expect(await documents().latestBody(child, 'answers')).toBe(
      `question: ${QUESTION}\nanswer: The planner decided: Ids are numbers.\n`,
    );
    expect(await items()).toEqual([]);
    const chat = await chatOf();
    expect(chat.filter((entry) => entry.key.startsWith('decision-')).map((entry) => entry.text)).toEqual([
      'Ids are numbers.',
    ]);
    expect(chat.filter((entry) => entry.kind === 'escalation')).toEqual([]);
    // The epic's planner answered alone: the backlog's planner was never asked.
    expect(askedWith('backlog-plan', QUESTION)).toEqual([]);
    expect(flow.launched.slice(before)).toEqual([child]);
    await expectNothingOpen(child);
  });

  it('does not show the person a question of a part again that the person answered once, and gives the part the answer', async () => {
    await boot([{ block: { escalate: WORDS } }]);
    const child = await epicWithAskingPart();
    const epic = (await get(RunRepository).findRun(KEY))!;
    const at = new Date(flow.app.clock.now()).toISOString();
    const record = [
      { asker: 'subtask:a', decide: `- ${QUESTION}`, answer: 'The planner decided: Ids are numbers.', at },
    ];
    await documents().putDocument(epic, 'answered_questions', JSON.stringify(record));

    await epicPass();

    expect(await items()).toEqual([]);
    expect(await documents().latestBody(child, 'answers')).toContain('answer: The planner decided: Ids are numbers.');
    expect(await documents().latestBody(KEY, 'contract')).toContain('Ids are numbers.');
  });
});
