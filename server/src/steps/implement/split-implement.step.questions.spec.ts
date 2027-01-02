import { seedSession } from '../../testing/memory-agent-steps';
import { AgentStepRepository } from '../../history/visits/agent-step.repository';
import 'reflect-metadata';
import { storeRun } from '../../testing/store-run.spec-helpers';
import { resultAnswer } from '../../testing/result-answer';
import { mkdirSync } from 'fs';
import { join } from 'path';
import { AGENT_RUNNER, type AgentRunInput, type AgentRunResult } from '../../agent/run/runner';
import { agentFor } from '../../config/agents/agents';
import { AppConfig } from '../../config/env/env';
import { runBusy } from '../../history/commands/run-busy';
import { VisitRepository } from '../../history/visits/visit.repository';
import { agentStateDir } from '../../sandbox/launch/launch';
import { RunQueriesService } from '../../api/run-queries/run-queries.service';
import { openQuestions } from '../shared/questions/answers';
import { DocumentRepository } from '../../history/documents/document.repository';
import { RunRepository } from '../../history/runs/run.repository';
import { storedState, writeRunState } from '../../history/run-state';
import { CommandService } from '../../pipeline/commands/command.service';
import { SubtaskPort } from '../../pipeline/subtasks/port';
import { SubtaskPlannerAnswer } from '../../pipeline/subtasks/planner-answer';
import { PlanChatStore } from '../../history/backlog/plan-chat.store';
import { renderQuestions } from '../research/record';
import { renderAnswers } from '../shared/questions/answers';
import { settlePart } from '../shared/questions/epic-copies';
import { type TestApp } from '../../testing/test-app';

import { PERSON_RESUME } from '../../pipeline/commands/resume-sender';
import {
  KEY,
  child,
  finish,
  parentState,
  pass,
  seedParent,
  settle,
  task,
  tasksOf,
  work,
  world,
} from './split-implement.spec-helpers';

describe('subtask questions', () => {
  let app: TestApp;

  afterEach(async () => {
    jest.restoreAllMocks();
    await app.close();
  });

  /** A parent with a plan chat and subtasks that have run once; the planner's replies are scripted. */
  async function questionWorld(
    replies: (prompt: string) => { text: string; value?: Record<string, unknown>; exitCode?: number },
    seeded = [task('a'), task('b')],
  ) {
    const built = await world();
    app = built.app;
    const documents = app.app.get(DocumentRepository);
    const parent = await seedParent(app, seeded);
    await documents.putDocument(parent, 'contract', '- names are camelCase\n');
    await documents.putDocument(parent, 'repos', 'demo\n');
    const runtime = agentFor(app.app.get(AppConfig).env, parent, 'plan').runtime;
    mkdirSync(join(app.root, 'data'), { recursive: true });
    mkdirSync(agentStateDir(app.root, KEY, 'plan'), { recursive: true });
    await seedSession(app.app.get(AgentStepRepository), KEY, 'plan', { chatId: 'chat-1', runtime });
    mkdirSync(join(app.root, 'worktrees', KEY, 'demo'), { recursive: true });
    const prompts: string[] = [];
    jest
      .spyOn(app.app.get<{ run: (input: AgentRunInput) => Promise<AgentRunResult> }>(AGENT_RUNNER), 'run')
      .mockImplementation((input) => {
        prompts.push(input.prompt);
        const { text, value, exitCode = 0 } = replies(input.prompt);
        return Promise.resolve({
          responseText: text || value ? resultAnswer('Done.', value ?? { decision: text }) : text,
          chatId: 'chat-1',
          tokensIn: 10,
          tokensOut: 5,
          usd: 0.5,
          killReason: null,
          exitCode,
          resumed: true,
          calls: 1,
          samples: [],
          durationMs: 1,
          startedAt: new Date(0).toISOString(),
          finishedAt: new Date(1).toISOString(),
        });
      });
    await pass(app);
    return { parent, prompts, documents, launched: built.launched };
  }

  /** The subtask run waits in research for its questions. */
  async function ask(id: string, questions: string, step = 'research'): Promise<void> {
    const run = await child(app, id);
    writeRunState(run, { status: 'waiting', currentStep: step });
    await storeRun(app.app.get(RunRepository), run);
    await app.app.get(DocumentRepository).putDocument(run, 'questions', questions);
  }

  it('answers a question from the plan chat of the parent, as a plan visit, and records it under decisions', async () => {
    const { prompts, documents, parent } = await questionWorld(() => ({ text: 'Use a column.' }));
    await ask('a', '- which field?\n');
    const before = await tasksOf(app);

    await pass(app);

    expect((await app.app.get(RunRepository).findRun(KEY))?.agentCalls).toBe(1);
    expect(prompts[0]).toContain('Subtask a asks:\n- which field?');
    expect(prompts[0]).toContain('names are camelCase');
    expect(await documents.latestBody(`${KEY}-a`, 'answers')).toBe(
      'question: which field?\nanswer: The planner decided: Use a column.\n',
    );
    expect(await documents.latestBody(KEY, 'contract')).toBe(
      '- names are camelCase\n\ndecisions:\n- subtask a at 2026-01-01T00:00:00.000Z: Use a column.\n',
    );
    // The part's open question is its epic's planner's, so the task only gains the note of that wait.
    const note = "a asks the planner of the parent: waiting for the epic's planner";
    expect(await tasksOf(app)).toEqual(before.map((task) => (task.id === 'a' ? { ...task, note } : task)));
    const visits = await app.app.get(VisitRepository).listStats(parent.id);
    expect(visits.filter((visit) => visit.step === 'plan').map((visit) => visit.status)).toEqual(['done']);
    expect((await app.app.get(RunRepository).findRun(KEY))?.spentUsd).toBe(0.5);
  });

  it("answers a question again on a person's start of the parent's implement, and the door does not refuse it", async () => {
    const { prompts, documents } = await questionWorld(() => ({ text: 'Use a column.' }));
    await ask('a', '- which field?\n');
    await pass(app);
    expect(prompts).toHaveLength(1);
    await documents.putDocument(await child(app, 'a'), 'answers', '');
    await ask('a', '- which field?\n');

    await pass(app, { startBy: 'person' });

    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain('Subtask a asks:\n- which field?');
  });

  it('applies the actions of the answer: a task that has not started is changed with its reason, and the asking task goes on', async () => {
    const { prompts, documents } = await questionWorld(
      () => ({
        text: '',
        value: {
          decision: 'b takes the docs.',
          changeTask: [{ id: 'b', reason: 'a hands the docs over', description: 'Does b and the docs' }],
        },
      }),
      [task('a'), task('b', ['a'])],
    );
    await ask('a', '- who writes the docs?\n');

    await pass(app);

    expect(prompts[0]).toContain('- b (waiting): ');
    expect((await tasksOf(app)).find((item) => item.id === 'b')?.description).toBe('Does b and the docs');
    expect(await documents.latestBody(`${KEY}-a`, 'answers')).toBe(
      'question: who writes the docs?\nanswer: The planner decided: b takes the docs.\n',
    );
    expect(await documents.latestBody(KEY, 'contract')).toContain('b takes the docs.');
    for (const key of [KEY, `${KEY}-b`]) {
      expect(await documents.latestBody(key, 'plan_chat')).toContain('a hands the docs over');
    }
    const chat = JSON.parse((await documents.latestBody(KEY, 'plan_chat')) ?? '{}') as {
      entries: { kind: string; text: string }[];
    };
    expect(chat.entries.map((entry) => [entry.kind, entry.text])).toEqual([
      ['question', 'Subtask a asks: - who writes the docs?'],
      ['answer', 'b takes the docs.'],
    ]);
  });

  it('follows the keep lines when the answer drops tasks: a dropped task leaves its lines, and a line no task carries goes with its reason', async () => {
    const covering = (id: string, covers: string[]) => ({ ...task(id, ['a']), covers });
    const { documents, parent } = await questionWorld(
      () => ({
        text: '',
        value: {
          decision: 'b and e are not needed.',
          dropTask: [
            { id: 'b', reason: 'c does the same' },
            { id: 'e', reason: 'nobody needs it' },
          ],
        },
      }),
      [task('a'), covering('b', ['R1']), covering('c', ['R1']), covering('e', ['R9'])],
    );
    const line = (capability: string, tasks: string[]) => ({ capability, proof: `${capability}.spec.ts`, tasks });
    const lines = [line('login', ['b', 'a']), line('export', ['b']), line('legacy', ['e'])];
    await documents.putDocument(parent, 'keep', `${JSON.stringify(lines)}\n`);
    await ask('a', '- which tasks stay?\n');

    await pass(app);

    expect(JSON.parse((await documents.latestBody(KEY, 'keep')) ?? '[]')).toEqual([
      line('login', ['a']),
      line('export', ['c']),
    ]);
    const chat = JSON.parse((await documents.latestBody(KEY, 'plan_chat')) ?? '{}') as {
      revisions: { reason: string; dropped: string[] }[];
    };
    expect(chat.revisions.map((revision) => revision.reason)).toContain(
      'Kept capability "legacy" goes: its tasks were dropped and no task left covers their requirements',
    );
  });

  it('writes no keep document when the answer drops nothing', async () => {
    const { documents } = await questionWorld(() => ({ text: 'Use a column.' }));
    await ask('a', '- which field?\n');

    await pass(app);

    expect(await documents.latestBody(KEY, 'keep')).toBeNull();
    expect(await documents.latestBody(KEY, 'requirement_list')).toBeNull();
  });

  it('takes a change the planner stored: it adds a requirement, a task and a keep line, once, with no question asked', async () => {
    const { documents, parent } = await questionWorld(() => ({ text: '' }));
    const change = {
      key: 'message-1',
      at: '2026-01-01T00:00:00.000Z',
      source: 'A person asked',
      answer: {
        decision: 'Docs get their own task.',
        requirements: ['The docs are written'],
        addTask: [{ ...task('docs'), covers: ['R1'] }],
        keep: [{ capability: 'login', proof: 'login.spec.ts', tasks: ['docs'] }],
      },
    };
    await documents.putDocument(parent, 'planner_changes', `${JSON.stringify([change])}\n`);

    await pass(app);

    expect((await tasksOf(app)).map((item) => item.id)).toEqual(['a', 'b', 'docs']);
    expect(JSON.parse((await documents.latestBody(KEY, 'requirement_list')) ?? '[]')).toEqual([
      { id: 'R1', text: 'The docs are written' },
    ]);
    expect(JSON.parse((await documents.latestBody(KEY, 'keep')) ?? '[]')).toHaveLength(1);
    expect(JSON.parse((await documents.latestBody(KEY, 'starter_taken')) ?? '[]')).toEqual(['message-1']);
    const chat = JSON.parse((await documents.latestBody(KEY, 'plan_chat')) ?? '{}') as {
      revisions: { reason: string }[];
    };
    expect(chat.revisions.map((revision) => revision.reason)).toEqual(['A person asked: Docs get their own task.']);
  });

  it('does not apply the change of a task that has started, and asks whoever started the run when the planner keeps it', async () => {
    let calls = 0;
    const { documents } = await questionWorld(() => {
      calls += 1;
      return { text: '', value: { decision: 'Use ids.', changeTask: [{ id: 'b', reason: 'x', title: 'New' }] } };
    });
    await ask('a', '- which?\n');

    await pass(app);

    expect(calls).toBeGreaterThan(1);
    expect(await documents.latestBody(KEY, 'subtask_questions')).toContain('Subtask a asks: - which?');
    expect(await documents.latestBody(`${KEY}-a`, 'answers')).toBeNull();
    expect((await tasksOf(app)).find((item) => item.id === 'b')?.title).not.toBe('New');
  });

  it('tells the subtask to decide itself, and leaves the contract alone, when the planner fails', async () => {
    const { documents, parent } = await questionWorld(() => ({ text: '', exitCode: 1 }));
    await ask('a', '- which field?\n');

    await pass(app);

    expect(await documents.latestBody(`${KEY}-a`, 'answers')).toBeNull();
    expect(await documents.latestBody(KEY, 'contract')).toBe('- names are camelCase\n');
    const visits = await app.app.get(VisitRepository).listStats(parent.id);
    expect(visits.filter((visit) => visit.step === 'plan').map((visit) => visit.status)).toEqual(['failed']);
    const view = await app.app.get(RunQueriesService).flow(KEY);
    expect(view.items).toHaveLength(1);
    expect(view.items[0].label).toMatch(/^Subtask a asks: - which field\?/);
    expect(view.state).toBe('waiting');
    // The part's question holds the part only; the epic's pass goes on.
    expect(view.stateReason?.code).toBe('SUBTASKS_RUNNING');
  });

  it('sends the answer of the person to a subtask waiting in research and records it under decisions', async () => {
    const { documents, parent } = await questionWorld(() => ({ text: '', exitCode: 1 }));
    await ask('a', '- which field?\n');
    await pass(app);
    const [question] = (await app.app.get(RunQueriesService).flow(KEY)).items;
    await documents.putDocument(parent, 'answers', `question: ${question.id}\nanswer: Use a column.\n`);

    await pass(app);

    expect(await documents.latestBody(`${KEY}-a`, 'answers')).toBe(
      'question: which field?\nanswer: The person answered: Use a column.\n',
    );
    expect(await documents.latestBody(KEY, 'contract')).toContain(
      '- subtask a at 2026-01-01T00:00:00.000Z: Use a column.',
    );
    expect((await app.app.get(RunRepository).findRun(KEY))?.agentCalls).toBe(1);
    expect((await documents.latestBody(KEY, 'subtask_questions'))?.trim()).toBe('');
  });

  it('asks the other waiting part when a turn ends on questions that were answered meanwhile, and changes nothing of that turn', async () => {
    const { documents } = await questionWorld(() => ({ text: 'Use a column.' }));
    await ask('a', '- which field?\n');
    await ask('b', '- which table?\n');
    const a = await child(app, 'a');
    const turn: SubtaskPlannerAnswer['askAbout'] = Reflect.get(SubtaskPlannerAnswer.prototype, 'askAbout');
    jest.spyOn(SubtaskPlannerAnswer.prototype, 'askAbout').mockImplementation(async function (
      this: SubtaskPlannerAnswer,
      ...args
    ) {
      // A person answers the part's question while the planner works on it.
      if (args[1].id === 'a')
        await documents.putDocument(a, 'answers', renderAnswers([['which field?', 'The person answered: id']]));
      return turn.apply(this, args);
    });

    await pass(app);

    expect(await documents.latestBody(`${KEY}-a`, 'answers')).toBe(
      'question: which field?\nanswer: The person answered: id\n',
    );
    expect(await documents.latestBody(`${KEY}-b`, 'answers')).toBe(
      'question: which table?\nanswer: The planner decided: Use a column.\n',
    );
    const contract = (await documents.latestBody(KEY, 'contract')) ?? '';
    expect(contract).toContain('- subtask b at');
    expect(contract).not.toContain('- subtask a at');
    const chat = await app.app.get(PlanChatStore).read(KEY);
    expect(chat.entries.filter((entry) => entry.key.startsWith('late-a-'))).toHaveLength(1);
  });

  it('gives a question the part asked during a late turn its own turn, and the old answer from above closes nothing', async () => {
    const { documents, prompts, launched } = await questionWorld(() => ({ text: 'Use a column.' }));
    await ask('a', '- which field?\n');
    const a = await child(app, 'a');
    const turn: SubtaskPlannerAnswer['askAbout'] = Reflect.get(SubtaskPlannerAnswer.prototype, 'askAbout');
    const late = jest.spyOn(SubtaskPlannerAnswer.prototype, 'askAbout').mockImplementation(async function (
      this: SubtaskPlannerAnswer,
      ...args
    ) {
      // While the planner works, a person answers the part's question and the part asks a new one.
      await documents.putDocument(a, 'answers', renderAnswers([['which field?', 'The person answered: id']]));
      await documents.putDocument(a, 'questions', renderQuestions(['which field?', 'which index?']));
      return turn.apply(this, args);
    });

    await pass(app);
    late.mockRestore();
    const started = [...launched];

    const answers = async () => (await documents.latestBody(`${KEY}-a`, 'answers')) ?? '';
    expect(await answers()).toBe('question: which field?\nanswer: The person answered: id\n');
    expect((await documents.latestBody(KEY, 'contract')) ?? '').not.toContain('- subtask a at');
    // An answer from above to the old question arrives after the new one was asked: it counts for no question.
    expect(await app.app.get(SubtaskPort).deliverAnswer(a, 'The epic decided: name', ['which field?'])).toBe('sent');
    expect(await answers()).toBe('question: which field?\nanswer: The person answered: id\n');
    expect(launched).toEqual(started);

    await pass(app);

    expect(prompts.at(-1)).toContain('which index?');
    expect(await answers()).toBe(
      'question: which field?\nanswer: The person answered: id\n\nquestion: which index?\nanswer: The planner decided: Use a column.\n',
    );
    expect(launched.slice(started.length)).toEqual([`${KEY}-a`]);
  });

  it('keeps the copy of three questions until the last is answered at the part, then drops it and asks nobody', async () => {
    const { documents, prompts } = await questionWorld(() => ({ text: '', value: { escalate: 'Which ones?' } }));
    await ask('a', '- one?\n- two?\n- three?\n');
    await pass(app);
    const copies = async () => openQuestions((await documents.latestBody(KEY, 'subtask_questions')) ?? '', []);
    expect(await copies()).toHaveLength(1);
    const a = await child(app, 'a');
    const settleAfter = async (...lines: string[]) => {
      await documents.putDocument(a, 'answers', renderAnswers(lines.map((line) => [line, 'The person answered: x'])));
      await settlePart(app.app.get(RunRepository), documents, app.app.get(PlanChatStore), a);
    };

    await settleAfter('one?');
    await settleAfter('one?', 'two?');
    expect(await copies()).toHaveLength(1);
    await settleAfter('one?', 'two?', 'three?');
    expect(await copies()).toEqual([]);
    const asked = prompts.length;
    await pass(app);

    expect(prompts).toHaveLength(asked);
    expect(JSON.parse((await documents.latestBody(`${KEY}-a`, 'question_record')) ?? '[]')).toEqual([]);
  });

  it("records on the part what it sent up: the copy's line, the ids of its questions and who holds it", async () => {
    const { documents } = await questionWorld(() => ({ text: '', exitCode: 1 }));
    await ask('a', '- which field?\n- which table?\n');

    await pass(app);

    const [line] = openQuestions((await documents.latestBody(KEY, 'subtask_questions')) ?? '', []);
    expect(JSON.parse((await documents.latestBody(`${KEY}-a`, 'question_record')) ?? '')).toEqual([
      { line, questions: ['which field?', 'which table?'], holder: 'person' },
    ]);
  });

  it('holds the asking part before its copy is stored, so a pass that ends early asks and holds again', async () => {
    const { documents, parent } = await questionWorld(() => ({ text: '', exitCode: 1 }));
    const seen: string[] = [];
    const port = app.app.get(SubtaskPort);
    const real = port.holdAsked.bind(port);
    jest.spyOn(port, 'holdAsked').mockImplementation(async (...args) => {
      seen.push((await documents.latestBody(parent.key, 'subtask_questions')) ?? '');
      return real(...args);
    });
    await ask('a', '- which field?\n');

    await pass(app);

    expect(seen.filter((body) => body.includes('Subtask a asks'))).toEqual([]);
    expect(seen.length).toBeGreaterThan(0);
    expect(await documents.latestBody(KEY, 'subtask_questions')).toContain('Subtask a asks');
  });

  it("keeps a line another writer adds to the epic's questions while the pass works, and the parts of a question that is no copy", async () => {
    const other: Promise<void>[] = [];
    const { documents, parent } = await questionWorld(() => ({ text: '', exitCode: 1 }));
    await documents.putDocument(
      parent,
      'question_parts',
      JSON.stringify([{ question: 'own?', parts: { decide: 'own?' } }]),
    );
    jest.spyOn(app.app.get(SubtaskPort), 'answer').mockImplementation(() => {
      other.push(documents.putDocument(parent, 'subtask_questions', '- Subtask b asks: - later?\n'));
      return Promise.resolve({ given: null, open: ['which field?'], ids: ['which field?'] });
    });
    await ask('a', '- which field?\n');

    await pass(app);
    await Promise.all(other);

    const lines = openQuestions((await documents.latestBody(KEY, 'subtask_questions')) ?? '', []);
    expect(lines.map((item) => item.slice(0, 16))).toEqual(['Subtask b asks: ', 'Subtask a asks: ']);
    expect(await documents.latestBody(KEY, 'question_parts')).toContain('own?');
  });

  it('asks no one again while the question for the person is open', async () => {
    const { documents } = await questionWorld(() => ({ text: '', exitCode: 1 }));
    await ask('a', '- which field?\n');
    await pass(app);
    const asked = await documents.latestBody(KEY, 'subtask_questions');

    await pass(app);

    expect((await app.app.get(RunRepository).findRun(KEY))?.agentCalls).toBe(1);
    expect(await documents.latestBody(KEY, 'subtask_questions')).toBe(asked);
  });

  it('does not ask the person a question that was answered before, and sends the stored answer to the subtask', async () => {
    const { documents, parent } = await questionWorld(() => ({ text: '', exitCode: 1 }));
    const record = [
      { asker: 'subtask:a', decide: '- which field?', answer: 'Use a column.', at: '2026-01-01T00:00:00.000Z' },
    ];
    await documents.putDocument(parent, 'answered_questions', JSON.stringify(record));
    await ask('a', '- which field?\n');

    await pass(app);

    expect(((await documents.latestBody(KEY, 'subtask_questions')) ?? '').trim()).toBe('');
    expect(await documents.latestBody(KEY, 'contract')).toContain(
      '- subtask a at 2026-01-01T00:00:00.000Z: Use a column.',
    );
    expect(await documents.latestBody(`${KEY}-a`, 'answers')).toBe(
      'question: which field?\nanswer: The person answered: Use a column.\n',
    );
  });

  it('asks two questions that wait at once one after the other, in task order', async () => {
    const { prompts, documents } = await questionWorld((prompt) => ({
      text: prompt.includes('Subtask a') ? 'A.' : 'B.',
    }));
    await ask('b', '- second?\n');
    await ask('a', '- first?\n');

    await pass(app);
    expect((await app.app.get(RunRepository).findRun(KEY))?.agentCalls).toBe(1);
    expect(await documents.latestBody(`${KEY}-b`, 'answers')).toBeNull();

    await pass(app);
    expect((await app.app.get(RunRepository).findRun(KEY))?.agentCalls).toBe(2);
    expect(prompts[1]).toContain('Subtask b asks:');
    expect(await documents.latestBody(KEY, 'contract')).toContain(
      '- subtask a at 2026-01-01T00:00:00.000Z: A.\n- subtask b at 2026-01-01T00:00:00.000Z: B.',
    );
  });

  it('keeps the planner reply on the part, sends it again, and does not ask the planner again, when the part was held', async () => {
    const { documents, parent } = await questionWorld(() => ({ text: 'Use a column.' }));
    await ask('a', '- which field?\n');
    const commands = app.app.get(CommandService);
    const submit = commands.submit.bind(commands);
    const busy = runBusy(`${KEY}-a`, (await app.app.get(RunRepository).findRun(`${KEY}-a`))!);
    jest.spyOn(commands, 'submit').mockRejectedValueOnce(busy).mockImplementation(submit);

    await pass(app);
    expect(await documents.latestBody(`${KEY}-a`, 'answers')).toBeNull();
    expect(await documents.latestBody(`${KEY}-a`, 'part_start')).toContain('"type":"answer"');

    await pass(app);
    expect(await documents.latestBody(`${KEY}-a`, 'part_start')).toBe('');
    expect((await app.app.get(RunRepository).findRun(KEY))?.agentCalls).toBe(1);
    expect(await documents.latestBody(`${KEY}-a`, 'answers')).toBe(
      'question: which field?\nanswer: The planner decided: Use a column.\n',
    );
    expect(await documents.latestBody(KEY, 'contract')).toContain(
      '- subtask a at 2026-01-01T00:00:00.000Z: Use a column.',
    );
    const visits = await app.app.get(VisitRepository).listStats(parent.id);
    expect(visits.filter((visit) => visit.step === 'plan')).toHaveLength(1);
  });

  it.each([
    ['the next pass', async () => void (await pass(app))],
    [
      "a person's resume of the epic",
      async () => {
        await app.app.get(CommandService).submit('resume', KEY, { ...PERSON_RESUME });
        await settle(app);
      },
    ],
  ])(
    'stores the answer to a part that is in flight at once, without failing the epic, and sends it once at %s',
    async (_name, next) => {
      const { documents } = await questionWorld(() => ({ text: 'Use a column.' }));
      await ask('a', '- which field?\n');
      const part = (await child(app, 'a')).key;
      let inFlight = true;
      const claimed = app.pipeline.claimed.bind(app.pipeline);
      jest.spyOn(app.pipeline, 'claimed').mockImplementation((key) => (inFlight && key === part) || claimed(key));

      await pass(app);

      expect((await app.app.get(RunRepository).findRun(KEY))?.status).toBe('waiting');
      expect((await parentState(app)).state).toBe('waiting');
      expect(await documents.latestBody(part, 'answers')).toBe(
        'question: which field?\nanswer: The planner decided: Use a column.\n',
      );
      expect(await documents.latestBody(part, 'part_start')).toBeNull();

      inFlight = false;
      await next();

      const answers = (await app.app.get(CommandService).listForRun((await child(app, 'a')).id)).filter(
        (command) => command.type === 'answer',
      );
      expect(answers.map((command) => command.state)).toEqual(['succeeded']);
    },
  );

  it('does not touch a subtask that is already past plan', async () => {
    const { documents } = await questionWorld(() => ({ text: 'late' }));
    await ask('a', '- which field?\n', 'plan-improve');

    await pass(app);

    expect((await app.app.get(RunRepository).findRun(KEY))?.agentCalls).toBe(0);
    expect(await documents.latestBody(`${KEY}-a`, 'answers')).toBeNull();
    expect(await documents.latestBody(KEY, 'contract')).toBe('- names are camelCase\n');
  });

  it('is not quiet while an open copy holds a stored answer: the pass hands it down and closes it, and the next pass finds nothing new', async () => {
    const { documents, parent } = await questionWorld(() => ({ text: '', exitCode: 1 }));
    const line = 'Subtask a asks: Do you approve the picture of home? (asked 2026-01-01T00:00:00.000Z)';
    await documents.putDocument(parent, 'subtask_questions', renderQuestions([line]));
    await pass(app);
    expect(openQuestions((await documents.latestBody(KEY, 'subtask_questions')) ?? '', [])).toEqual([line]);

    await documents.putDocument(parent, 'answers', renderAnswers([[line, 'The planner decided: OK.']]));
    await pass(app);

    expect(openQuestions((await documents.latestBody(KEY, 'subtask_questions')) ?? '', [])).toEqual([]);
    expect(await documents.latestBody(KEY, 'contract')).toContain('The planner decided: OK.');
    const runs = app.app.get(RunRepository);
    const before = (await runs.findRun(KEY))!;
    await pass(app);
    expect((await runs.findRun(KEY))!.revision).toBe(before.revision);
  });

  it('leaves the parent as it was for a pass that finds nothing new, and records the fingerprint', async () => {
    const built = await world();
    app = built.app;
    await seedParent(app, [task('a')]);
    await pass(app);
    await work(app, 'a');
    const runs = app.app.get(RunRepository);
    const before = (await runs.findRun(KEY))!;
    const visits = (await app.app.get(VisitRepository).listStats(before.id)).length;

    await pass(app);

    const after = (await runs.findRun(KEY))!;
    expect(after.revision).toBe(before.revision);
    expect(storedState(after).reason).toEqual(storedState(before).reason);
    expect(await app.app.get(VisitRepository).listStats(after.id)).toHaveLength(visits);
    expect(after.subtaskFingerprint).toBe(await runs.subtaskFingerprint(after));
  });

  it('records what a pass saw, so a pass that starts a subtask is followed by one that sees the start', async () => {
    const built = await world();
    app = built.app;
    await seedParent(app, [task('a'), task('b', ['a'])]);
    const runs = app.app.get(RunRepository);
    const subtasks = app.app.get(SubtaskPort);

    await pass(app);
    let parent = (await runs.findRun(KEY))!;
    expect(parent.subtaskFingerprint).not.toBeNull();
    expect(await subtasks.subtasksChanged(parent)).toBe(true);
    expect(storedState(parent).reason?.message).not.toMatch(/\d{4}-\d{2}-\d{2}T/);

    await pass(app);
    parent = (await runs.findRun(KEY))!;
    expect(await subtasks.subtasksChanged(parent)).toBe(false);

    await finish(app, 'a');
    expect(await subtasks.subtasksChanged(parent)).toBe(true);
  });
});
