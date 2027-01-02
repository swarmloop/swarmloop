import { handoffText } from '../steps/shared/visits/handoff';
import 'reflect-metadata';
import { storeRun } from './store-run.spec-helpers';
import { ERROR_CODES } from '../contract/reasons/error-codes';
import { parseSubtasks, type Subtask } from '../contract/steps/subtask';
import { DocumentRepository } from '../history/documents/document.repository';
import { StepStatEntity } from '../history/entities';
import { VisitRepository } from '../history/visits/visit.repository';
import { RunRepository } from '../history/runs/run.repository';
import { storedState, writeRunState } from '../history/run-state';
import { RunQueriesService } from '../api/run-queries/run-queries.service';
import { CommandRepository } from '../history/commands/command.repository';
import { CommandService } from '../pipeline/commands/command.service';
import { StartGate } from '../pipeline/commands/start-gate';
import { startByOf } from '../pipeline/commands/resume-sender';
import { SubtaskPlannerAnswer } from '../pipeline/subtasks/planner-answer';
import { SubtaskPort } from '../pipeline/subtasks/port';
import { renderMergeRequest } from '../steps/merge-request/record';
import { createFlowHarness } from './flow-harness';
import { assertInvariants } from './flow-invariants';
import { save } from './runs.spec-helpers';

const KEY = 'PROJ-460';

const task = (id: string, depends: string[] = []): Subtask => ({
  id,
  title: `Task ${id}`,
  description: `Do ${id}.`,
  depends,
  files: [`src/${id}.ts`],
  proof: `${id}.spec.ts`,
  status: 'waiting',
});

const requirements = `${JSON.stringify({
  prompt: 'Ship the field\n',
  tickets: [{ key: KEY, summary: 'Ship the field' }],
  plan: { name: 'plan', overview: '', items: ['do it'], decision: 'approve' },
})}\n`;

describe('a task that needs a sibling waits for it', () => {
  let flow: Awaited<ReturnType<typeof createFlowHarness>>;

  beforeEach(async () => {
    flow = await createFlowHarness(KEY, { env: { RUNS_PARALLEL: '4' } });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const runs = () => flow.app.app.get(RunRepository);
  const documents = () => flow.app.app.get(DocumentRepository);
  const child = async (id: string) => (await runs().findRun(`${KEY}-${id}`))!;
  const tasks = async () => parseSubtasks(await documents().latestBody(KEY, 'subtasks'));
  const statuses = async () => Object.fromEntries((await tasks()).map((item) => [item.id, item.status]));

  /** The starts of one subtask run after the epic's first pass. Other runs the parent touches, such as a rebase of a merged sibling, are not what these specs are about. */
  let started = 0;
  const relaunched = (id: string) => flow.launched.slice(started).filter((key) => key === `${KEY}-${id}`);

  /** The invariants do not know a run that waits for a person at implement: they read its state without the open questions. */
  async function pass(invariants = true): Promise<void> {
    await flow.app.pipeline.step('implement', KEY);
    await flow.app.settled();
    if (invariants) await assertInvariants(flow.app);
  }

  /** The rerun of a task ran its step, as it does with a model: its next rerun is a new event. */
  async function ran(id: string): Promise<void> {
    const run = await child(id);
    const now = new Date().toISOString();
    await flow.app.app.get(VisitRepository).saveStat(
      Object.assign(new StepStatEntity(), {
        runId: run.id,
        step: run.currentStep,
        attempt: 1,
        startedAt: now,
        finishedAt: now,
        durationMs: 0,
        status: 'ok',
      }),
    );
  }

  async function seedEpic(list: Subtask[]): Promise<void> {
    const parent = await save(runs(), KEY, 'implement', 'waiting');
    parent.epicAt = '2026-01-01T00:00:00.000Z';
    parent.projects = 'demo\n';
    await storeRun(runs(), parent);
    await documents().putDocument(parent, 'requirements', requirements);
    await documents().putDocument(parent, 'repos', 'demo\n');
    await documents().putDocument(parent, 'subtasks', `${JSON.stringify(list)}\n`);
    await pass();
    started = flow.launched.length;
  }

  /** The step of the subtask ended with `needs:`, as the step leaves it: waiting at that step, nothing committed. */
  async function needs(id: string, step: string, lines: string): Promise<void> {
    const run = await child(id);
    await documents().putDocument(run, 'repos', 'demo\n');
    await documents().putDocument(run, 'needs', `needs:\n${lines}\n`);
    writeRunState(run, {
      status: 'waiting',
      currentStep: step,
      reason: { code: ERROR_CODES.SUBTASK_WAITING, message: 'waiting' },
    });
    await storeRun(runs(), run);
  }

  /** The task's run works on its step, as a run does once its start took: a pass never reads it as one that has not started. */
  async function works(id: string): Promise<void> {
    const run = await child(id);
    run.activeAttempt = `attempt-${id}`;
    writeRunState(run, { status: 'running', currentStep: 'implement' });
    await storeRun(runs(), run);
  }

  /** The merge of a task takes time after the need that waited for it was written, unless `sameTime` says it did not. */
  async function done(id: string, iid: number, summary = '', sameTime = false): Promise<void> {
    if (!sameTime) flow.app.clock.advance(1000);
    const run = await child(id);
    await documents().putDocument(run, 'requirements', requirements);
    await documents().putDocument(run, 'repos', 'demo\n');
    const record = { project: 'demo', iid, url: `https://code.example/demo/${iid}`, draft: false, summary };
    await documents().putDocument(run, 'merge_request', renderMergeRequest([record]));
    run.codeHost = 'gitlab';
    writeRunState(run, { status: 'done', currentStep: 'done' });
    await storeRun(runs(), run);
  }

  it.each(['research', 'plan', 'implement'])(
    'waits at %s, gets the edge and a decision, and runs the step again once the sibling merged',
    async (step) => {
      await seedEpic([task('a'), task('b')]);
      await needs('a', step, '- b: the retry policy');

      await pass();

      expect((await tasks()).find((item) => item.id === 'a')?.depends).toEqual(['b']);
      expect(await documents().latestBody(KEY, 'contract')).toContain('- a depends on b: the retry policy');
      expect(relaunched('a')).toEqual([]);
      expect(await documents().latestBody(`${KEY}-a`, 'needs')).toContain('b: the retry policy');

      await done('b', 1, 'adds the retry policy');
      await pass();
      expect((await statuses()).b).toBe('merged');
      await pass();

      expect(relaunched('a')).toEqual([`${KEY}-a`]);
      expect(await documents().latestBody(`${KEY}-a`, 'needs')).toBe('');
      expect(handoffText(await documents().latestBody(`${KEY}-a`, 'handoff'))).toContain(
        `## ${step}\nb merged: adds the retry policy`,
      );

      await done('a', 2);
      await flow.app.pipeline.step('implement', KEY);
      expect(await statuses()).toEqual({ a: 'merged', b: 'merged' });
      expect((await runs().findRun(KEY))?.currentStep).toBe('checks');
    },
  );

  it('holds a task that needs an unmerged sibling it depends on with no question, and reruns it once that sibling merges', async () => {
    await seedEpic([task('a'), task('b')]);
    await needs('a', 'implement', '- b: the writers');
    await pass();
    await ran('a');

    const waits = async () => {
      const run = await child('a');
      const reason = storedState(run).reason;
      return { status: run.status, reason: { code: reason?.code, message: reason?.message } };
    };
    const held = {
      status: 'waiting',
      reason: { code: ERROR_CODES.SUBTASK_WAITING, message: 'waiting for Task b (the writers)' },
    };
    expect(await waits()).toEqual(held);
    expect((await view()).items).toEqual([]);

    const admission = await flow.app.app.get(StartGate).admit(`${KEY}-a`, 'implement', { startBy: 'machine' });
    expect(admission).toEqual({ kind: 'blocked', message: 'waiting for Task b (the writers)' });
    expect(await waits()).toEqual(held);
    expect(relaunched('a')).toEqual([]);
    expect((await view()).items).toEqual([]);

    await done('b', 1, 'adds the writers');
    await pass();
    await pass();

    expect(relaunched('a')).toHaveLength(1);
    expect(await handoff()).toContain('b merged: adds the writers');
    expect((await view()).items).toEqual([]);
  });

  it('does not add the edge twice when the pass repeats', async () => {
    await seedEpic([task('a'), task('b')]);
    await needs('a', 'implement', '- b: the retry policy');

    await pass();
    await pass();

    const contract = (await documents().latestBody(KEY, 'contract')) ?? '';
    expect(contract.match(/a depends on b/g)).toHaveLength(1);
    expect((await tasks()).find((item) => item.id === 'a')?.depends).toEqual(['b']);
  });

  it.each([
    ['itself', [task('a'), task('b')], '- a: its own result'],
    ['an unknown task', [task('a'), task('b')], '- zzz: something'],
    ['a task that depends on it', [task('a'), task('b', ['a'])], '- b: its result'],
  ])('puts a need that names %s to the planner and adds no edge', async (_name, list, line) => {
    await seedEpic(list);
    jest.spyOn(flow.app.app.get(SubtaskPort), 'askAbout').mockResolvedValue('Build it in this task.');
    await needs('a', 'implement', line);

    await pass();

    expect((await tasks()).find((item) => item.id === 'a')?.depends).toEqual([]);
    expect(await documents().latestBody(KEY, 'contract')).toContain('- subtask a: Build it in this task.');
    expect(relaunched('a')).toEqual([`${KEY}-a`]);
    expect(handoffText(await documents().latestBody(`${KEY}-a`, 'handoff'))).toContain('Build it in this task.');
    expect(await documents().latestBody(`${KEY}-a`, 'needs')).toBe('');
  });

  const NOT_BUILT =
    'Do the part your task needs inside your task, or keep the current shape and write it as not built.';
  const NOBODY = 'No one can answer these questions';
  const view = () => flow.app.app.get(RunQueriesService).flow(KEY);
  const handoff = async () => handoffText(await documents().latestBody(`${KEY}-a`, 'handoff'));

  it('puts a need that names no task to the person as a question when the planner gives no answer, and the task waits for it', async () => {
    await seedEpic([task('a'), task('b')]);
    jest.spyOn(flow.app.app.get(SubtaskPort), 'askAbout').mockResolvedValue(null);
    await needs('a', 'research', '- zzz: something');

    await pass(false);

    // A need that names no task is a question now: with no answer it goes to the person and the task waits for it.
    expect(relaunched('a')).toEqual([]);
    expect(await handoff()).not.toContain('zzz cannot go first');
    expect(await handoff()).not.toContain(NOBODY);
    const asked = await view();
    expect(asked.items).toHaveLength(1);
    expect(asked.items[0].label.startsWith('Subtask a asks: a needs zzz: something')).toBe(true);
  });

  it('puts a refused need to the person with the words of an escalation, and does not rerun the task', async () => {
    await seedEpic([task('a'), task('b', ['a'])]);
    jest
      .spyOn(flow.app.app.get(SubtaskPort), 'askAbout')
      .mockResolvedValue({ escalate: 'The person picks which of a and b goes first.' });
    await needs('a', 'implement', '- b: its result');

    await pass(false);

    expect(relaunched('a')).toEqual([]);
    expect(await handoff()).not.toContain('b cannot go first');
    const asked = await view();
    expect(asked.items).toHaveLength(1);
    expect(asked.items[0].label).toContain('The person picks which of a and b goes first.');
  });

  it('reruns a task that needs a sibling that depends on it once, with the reason in its handoff', async () => {
    await seedEpic([task('a'), task('b', ['a'])]);
    jest.spyOn(flow.app.app.get(SubtaskPort), 'askAbout').mockResolvedValue(null);
    await needs('a', 'implement', '- b: its result');

    await pass();

    expect(relaunched('a')).toHaveLength(1);
    expect(await handoff()).toContain(
      `b cannot go first: b depends on a, so waiting for it would never end. ${NOT_BUILT}`,
    );
    expect(await handoff()).not.toContain(NOBODY);
  });

  it('puts the same refused need to the person, and the answer reaches the task', async () => {
    await seedEpic([task('a'), task('b', ['a'])]);
    jest.spyOn(flow.app.app.get(SubtaskPort), 'askAbout').mockResolvedValue(null);
    await needs('a', 'implement', '- b: its result');
    await pass();
    await ran('a');
    await needs('a', 'implement', '- b: its result');

    await pass(false);

    expect(relaunched('a')).toHaveLength(1);
    const asked = await view();
    expect(asked.items).toHaveLength(1);
    expect(asked.items[0].label.startsWith('Subtask a asks:')).toBe(true);
    expect(asked.state).toBe('waiting');
    expect(asked.stateReason?.code).toBe('SUBTASKS_RUNNING');
    // The question holds only the part that asked, which waits for the person.
    expect(storedState(await child('a')).reason?.code).toBe('NEEDS_ANSWERS');
    expect(relaunched('a')).toHaveLength(1);

    await flow.app.app.get(CommandService).submit('answer', KEY, {
      answers: [{ kind: 'question', id: asked.items[0].id, body: 'Build it in a.' }],
      source: 'person',
    });
    await flow.app.settled();

    expect(relaunched('a')).toHaveLength(2);
    expect(await handoff()).toContain('Build it in a.');
    expect(await handoff()).not.toContain(NOBODY);
    expect(await documents().latestBody(KEY, 'contract')).toMatch(
      /- subtask a at \S+: The person answered: Build it in a\./,
    );
    const after = await view();
    expect(after.items).toEqual([]);
    expect(after.stateReason?.code).not.toBe('NEEDS_ANSWERS');
  });

  it('sends the planner answer to a repeated refused need without asking the person', async () => {
    await seedEpic([task('a'), task('b', ['a'])]);
    jest
      .spyOn(flow.app.app.get(SubtaskPort), 'askAbout')
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce('Build it in this task.');
    await needs('a', 'implement', '- b: its result');
    await pass();
    await ran('a');
    await needs('a', 'implement', '- b: its result');

    await pass(false);

    expect(relaunched('a')).toHaveLength(2);
    expect(await handoff()).toContain('Build it in this task.');
    expect((await view()).items).toEqual([]);
    expect(await documents().latestBody(KEY, 'subtask_questions')).toBeFalsy();
  });

  it('lets a task that waits for a sibling free its slot, so the sibling can start', async () => {
    await flow.close();
    flow = await createFlowHarness(KEY, { env: { RUNS_PARALLEL: '1' } });
    await seedEpic([task('a'), task('b')]);
    expect(await statuses()).toEqual({ a: 'running', b: 'waiting' });
    await needs('a', 'implement', '- b: the retry policy');
    // The place a freed is kept for the epic and its pass is woken by that event: a direct pass would race it.
    await flow.app.settled();

    await pass();

    expect((await statuses()).b).toBe('running');
  });

  /** The subtask run waits in code review for the person, as its step leaves it. */
  async function askedByReview(id: string, question: string): Promise<void> {
    const run = await child(id);
    await documents().putDocument(run, 'repos', 'demo\n');
    await documents().putDocument(run, 'review_questions', `- ${question}\n`);
    writeRunState(run, { status: 'waiting', currentStep: 'code-review' });
    await storeRun(runs(), run);
  }

  const REVIEW_QUESTION = 'code still returns: x Implement answered: nothing. Which holds? (asked t)';

  it('sends the planner answer to the question of a subtask waiting in code review', async () => {
    await seedEpic([task('a'), task('b')]);
    jest.spyOn(SubtaskPlannerAnswer.prototype, 'askAbout').mockResolvedValue({ decision: 'Keep the catch-up.' });
    await askedByReview('a', REVIEW_QUESTION);

    await pass(false);

    expect(await documents().latestBody(`${KEY}-a`, 'answers')).toBe(
      `question: ${REVIEW_QUESTION}\nanswer: The planner decided: Keep the catch-up.\n`,
    );
    expect(await documents().latestBody(KEY, 'contract')).toMatch(/- subtask a at \S+: Keep the catch-up\./);
  });

  it('puts the question of a subtask waiting in code review to the person when the planner gives none', async () => {
    await seedEpic([task('a'), task('b')]);
    jest.spyOn(SubtaskPlannerAnswer.prototype, 'askAbout').mockResolvedValue(null);
    await askedByReview('a', REVIEW_QUESTION);

    await pass(false);

    const asked = await view();
    expect(asked.items).toHaveLength(1);
    expect(asked.items[0].label).toContain(`Subtask a asks: - ${REVIEW_QUESTION}`);
    expect(asked.stateReason?.code).toBe('SUBTASKS_RUNNING');
    expect(storedState(await child('a')).reason?.code).toBe('NEEDS_ANSWERS');

    await flow.app.app.get(CommandService).submit('answer', KEY, {
      answers: [{ kind: 'question', id: asked.items[0].id, body: 'Keep it.' }],
      source: 'person',
    });
    await flow.app.settled();

    expect(await documents().latestBody(`${KEY}-a`, 'answers')).toBe(
      `question: ${REVIEW_QUESTION}\nanswer: The person answered: Keep it.\n`,
    );
    expect((await view()).items).toEqual([]);
  });

  /** Who started the task's runs again, from the resume commands the gate stored. */
  async function startsOf(id: string) {
    const run = await child(id);
    return (await flow.app.app.get(CommandRepository).listForRun(run.id))
      .filter((command) => command.type === 'resume')
      .map((command) => startByOf(command));
  }

  it('puts a need that names a sibling merged before the need was written to the planner, and its answer reruns the task once as a planner start', async () => {
    await seedEpic([task('a'), task('b')]);
    await works('a');
    await done('b', 1, 'adds the retry policy');
    await pass();
    expect((await statuses()).b).toBe('merged');
    flow.app.clock.advance(60_000);
    jest.spyOn(flow.app.app.get(SubtaskPort), 'askAbout').mockResolvedValue('Keep the policy in b.');
    await needs('a', 'implement', '- b: which retry policy wins');

    await pass();
    await pass();

    expect(relaunched('a')).toEqual([`${KEY}-a`]);
    expect(await handoff()).toContain('Keep the policy in b.');
    expect(await handoff()).not.toContain('b merged: adds the retry policy');
    expect(await startsOf('a')).toContainEqual({ by: 'planner', level: 1 });
    expect(await documents().latestBody(KEY, 'contract')).toMatch(/- subtask a: Keep the policy in b\./);
  });

  it('reruns a task with the merged sibling when the need was written after the sibling finished and before it merged', async () => {
    await seedEpic([task('a'), task('b')]);
    await works('a');
    await done('b', 1, 'adds the retry policy');
    flow.app.clock.advance(60_000);
    const asked = jest.spyOn(flow.app.app.get(SubtaskPort), 'askAbout').mockResolvedValue('Keep the policy in b.');
    await needs('a', 'implement', '- b: which retry policy wins');
    flow.app.clock.advance(1000);

    await pass();
    await pass();

    expect(asked).not.toHaveBeenCalled();
    expect(relaunched('a')).toEqual([`${KEY}-a`]);
    expect(await handoff()).toContain('b merged: adds the retry policy');
  });

  it('puts a need that names a sibling merged at the very time the need was written to the planner as a question', async () => {
    await seedEpic([task('a'), task('b')]);
    await done('b', 1, 'adds the retry policy', true);
    await pass();
    expect((await statuses()).b).toBe('merged');
    jest.spyOn(flow.app.app.get(SubtaskPort), 'askAbout').mockResolvedValue('Keep the policy in b.');
    await needs('a', 'implement', '- b: which retry policy wins');

    await pass();

    expect(await handoff()).toContain('Keep the policy in b.');
    expect(await handoff()).not.toContain('b merged: adds the retry policy');
    expect(await startsOf('a')).toContainEqual({ by: 'planner', level: 1 });
  });

  it('puts a need that names no task to the planner as a question and reruns the task with its answer as a planner start', async () => {
    await seedEpic([task('a'), task('b')]);
    jest.spyOn(flow.app.app.get(SubtaskPort), 'askAbout').mockResolvedValue('Build it in this task.');
    await needs('a', 'implement', '- zzz: something');

    await pass();

    expect(relaunched('a')).toEqual([`${KEY}-a`]);
    expect(await handoff()).toContain('Build it in this task.');
    expect(await handoff()).not.toContain('cannot go first');
    expect(await startsOf('a')).toContainEqual({ by: 'planner', level: 1 });
  });

  it('does not ask the person again when the pass repeats on a question that reached the starter', async () => {
    await seedEpic([task('a'), task('b')]);
    jest.spyOn(flow.app.app.get(SubtaskPort), 'askAbout').mockResolvedValue(null);
    await needs('a', 'implement', '- zzz: something');
    await pass(false);

    await pass(false);

    expect(relaunched('a')).toEqual([]);
    const asked = await view();
    expect(asked.items).toHaveLength(1);
    expect(asked.stateReason?.code).toBe('SUBTASKS_RUNNING');
    expect(storedState(await child('a')).reason?.code).toBe('NEEDS_ANSWERS');
  });
});
