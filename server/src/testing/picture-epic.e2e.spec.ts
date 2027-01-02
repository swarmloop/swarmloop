import 'reflect-metadata';
import { mkdirSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { DocumentRepository } from '../history/documents/document.repository';
import { seedSession } from './memory-agent-steps';
import { agentFor } from '../config/agents/agents';
import { AppConfig } from '../config/env/env';
import { AgentStepRepository } from '../history/visits/agent-step.repository';
import { agentStateDir } from '../sandbox/launch/launch';
import { gate } from '../core/runtime/background-work.spec-helpers';
import { writeRunState } from '../history/run-state';
import { RunRepository } from '../history/runs/run.repository';
import { planFields, withPlan } from '../steps/plan/record';
import { storeRun } from './store-run.spec-helpers';
import { remember } from './runs.spec-helpers';
import { bootPictureFlow, planOf, turnOf } from './picture-flow.spec-helpers';

const KEY = 'm54';
const HOME = { html: '<html><body>Home</body></html>' };
const LOOK = 'drawn-home-20x10-light.png';

describe('an epic draws its picture in its own plan, and its part sees it and draws nothing for that page', () => {
  it('one OK of the epic covers its part: the part sees the picture as an approved look and draws no page of it', async () => {
    const pass = turnOf('Passing it on.');
    const relay = turnOf('Passing on the answer.');
    const world = await bootPictureFlow(
      KEY,
      'person',
      {
        plan: [planOf(HOME), planOf(), planOf(), planOf(HOME), planOf()],
        planner: [pass, relay],
      },
      { review: true },
    );
    const runs = await world.start(['a']);
    const epic = runs.a;

    // The epic draws its page in its own plan before it splits, and the person's OK goes through the one question path.
    await world.plan(epic);
    const item = (await world.items(epic)).at(-1)!;
    expect((await world.state(epic)).reason?.code).toBe('ASKS_PLANNER');
    pass.block.actions.push({ action: 'passQuestion', run: epic, question: item.id, reason: 'Please look.' });
    await world.plannerPass();
    relay.block.actions.push({
      action: 'answerRun',
      run: epic,
      answers: [{ body: 'Looks great, go ahead.' }],
      source: 'person',
      personMessage: await world.say('Looks great, go ahead.'),
      reason: 'The owner approved it in the chat.',
    });
    await world.plannerPass();
    await world.again(epic);

    expect(world.attached(epic)).toEqual([LOOK]);
    expect((await world.storedPlan(epic)).approvedLooks).toEqual([
      { page: 'home', picture: `/work/brief/attachments/${LOOK}`, scheme: 'light', width: 20, height: 10 },
    ]);
    expect(
      world
        .renders()
        .filter((render) => render.key === epic)
        .map((render) => render.page),
    ).toEqual(['home']);

    // The epic splits: its part is opened as attachments.e2e opens one, and its own plan runs next.
    const part = await world.get(RunRepository).openSubtask(`${epic}-a`, (await world.run(epic)).id, 'a');
    await world.plan(part.key);

    const seen = world.blocks.prompts.filter(
      (launch) => launch.step === 'plan' && launch.prompt.includes(`/work/brief/epics/${epic}/attachments/${LOOK}`),
    );
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.some((launch) => launch.prompt.includes('the drawing of "home" may not be drawn'))).toBe(true);
    expect(world.renders().filter((render) => render.key === part.key)).toEqual([]);
    expect(world.attached(part.key)).toEqual([]);
    expect((await world.run(part.key)).currentStep).toBe('plan-improve');

    // The part's plan is approved, so its implement, its checks and the reviewer run on the epic's picture.
    const documents = world.get(DocumentRepository);
    const requirements = (await documents.latestBody(part.key, 'requirements')) ?? '';
    const approved = {
      ...planFields(['build the home page - files: web/a/page.tsx - proof: a.spec.ts']),
      decision: 'approve' as const,
    };
    await documents.putDocument(await world.run(part.key), 'requirements', withPlan(requirements, approved));
    const tree = world.tree(part.key);
    const delegate = world.blocks.run.bind(world.blocks);
    jest.spyOn(world.blocks, 'run').mockImplementation((input) => {
      if (input.step === 'implement') {
        mkdirSync(dirname(join(tree, 'web/a/page.tsx')), { recursive: true });
        writeFileSync(join(tree, 'web/a/page.tsx'), 'export const page = 1;\n');
      }
      return delegate(input);
    });
    await world.step('implement', part.key);
    const implement = world.blocks.prompts.filter((launch) => launch.step === 'implement').at(-1);
    expect(implement?.prompt).toContain(
      `- home, 20x10, light: approved picture /work/brief/epics/${epic}/attachments/${LOOK}; no screenshot in the latest checks round`,
    );

    // The part's checks capture its page at the picture's size and scheme, so the look holds against that screenshot.
    await world.step('checks', part.key);
    expect((await world.run(part.key)).currentStep).toBe('code-review');

    await world.step('code-review', part.key);
    const reviewer = world.blocks.prompts.find((launch) => launch.step === 'code-review-requirements');
    expect(reviewer?.prompt).toContain(
      `- home, 20x10, light: /work/brief/images/checks/1/home-20x10-light.png against the approved picture /work/brief/epics/${epic}/attachments/${LOOK}`,
    );
  });

  /** The epic of the backlog's task `a`, at its implement step with one part `a` per id; its pass opens the parts. */
  async function epicOf(world: Awaited<ReturnType<typeof bootPictureFlow>>, ids: string[]): Promise<string> {
    const [epicKey] = Object.values(await world.start(['a']));
    const runs = world.get(RunRepository);
    const documents = world.get(DocumentRepository);
    const epic = await remember(runs, documents, epicKey, 'implement', 'waiting');
    epic.epicAt = '2026-01-01T00:00:00.000Z';
    epic.projects = 'demo\n';
    await storeRun(runs, epic);
    const plan = { name: 'plan', overview: '', items: ['do it'], decision: 'approve' };
    const requirements = { prompt: 'Ship\n', tickets: [{ key: epicKey, summary: 'Ship' }], plan };
    await documents.putDocument(epic, 'requirements', `${JSON.stringify(requirements)}\n`);
    await documents.putDocument(epic, 'contract', '- api (owner a): the api\n');
    const parts = ids.map((id) => ({
      id,
      title: `Task ${id}`,
      description: `Do ${id}.`,
      depends: [],
      files: [`web/${id}/page.tsx`],
      proof: `${id}.spec.ts`,
      status: 'waiting',
    }));
    await documents.putDocument(epic, 'subtasks', `${JSON.stringify(parts)}\n`);
    await world.step('implement', epicKey);
    return epicKey;
  }

  it('asks the person once for the picture a part draws while its epic waits, and the OK starts the part', async () => {
    const pass = turnOf('Passing it on.');
    const relay = turnOf('Passing on the answer.');
    const world = await bootPictureFlow(
      KEY,
      'person',
      { plan: [planOf(HOME), planOf()], planner: [pass, relay] },
      { review: true },
    );
    const epic = await epicOf(world, ['a']);
    const part = `${epic}-a`;
    expect((await world.state(epic)).reason?.code).toBe('SUBTASKS_RUNNING');

    // The part draws its page: the picture goes to the epic's own questions with its images, and no planner of the epic is asked.
    await world.plan(part);
    const [item] = await world.items(epic);
    expect(item.parts?.attachments?.map((image) => image.label)).toEqual([
      'New look: home, phone, light',
      'Now: home, phone, light',
    ]);
    expect(item.parts?.approval).toBe('person');
    expect(world.blocks.prompts.filter((launch) => launch.prompt.includes('Do you approve the picture'))).toEqual([]);

    // The backlog's planner is asked once and passes it on; the person's OK is relayed.
    pass.block.actions.push({ action: 'passQuestion', run: epic, question: item.id, reason: 'Please look.' });
    await world.plannerPass();
    relay.block.actions.push({
      action: 'answerRun',
      run: epic,
      answers: [{ body: 'Looks great, go ahead.' }],
      source: 'person',
      personMessage: await world.say('Looks great, go ahead.'),
      reason: 'The owner approved it in the chat.',
    });
    await world.plannerPass();
    expect(
      world.blocks.prompts.filter(
        (launch) => launch.step === 'backlog-plan' && launch.prompt.includes('approve the picture'),
      ),
    ).toHaveLength(1);

    // The epic's pass hands the OK down and starts the part, whose plan goes on with the approved look.
    const before = world.flow.launched.length;
    await world.step('implement', epic);
    expect(world.flow.launched.slice(before)).toEqual([part]);
    await world.again(part);
    expect((await world.storedPlan(part)).approvedLooks).toEqual([
      { page: 'home', picture: `/work/brief/attachments/${LOOK}`, scheme: 'light', width: 20, height: 10 },
    ]);
    expect(await world.items(epic)).toEqual([]);
    expect((await world.items(part)).filter((entry) => entry.answer === '')).toEqual([]);
  });

  it('asks the backlog planner once for the picture a part draws while its epic is in a pass', async () => {
    const decide = turnOf('The look is right.');
    const world = await bootPictureFlow(
      KEY,
      'planner',
      { plan: [{ block: { decision: 'Use text.' } }, planOf(HOME), planOf()], planner: [decide] },
      { review: true },
    );
    const epic = await epicOf(world, ['a', 'b']);
    const part = `${epic}-a`;
    const documents = world.get(DocumentRepository);

    // Part b asks a question; the epic's pass is held on it, so the epic is in a pass while part a draws its page.
    const asking = await world.run(`${epic}-b`);
    await documents.putDocument(asking, 'repos', 'demo\n');
    await documents.putDocument(asking, 'questions', '- Which type are the ids?\n');
    writeRunState(asking, { status: 'waiting', currentStep: 'research' });
    await storeRun(world.get(RunRepository), asking);
    const { root } = world.flow.app;
    mkdirSync(join(root, 'data'), { recursive: true });
    mkdirSync(agentStateDir(root, epic, 'plan'), { recursive: true });
    mkdirSync(join(root, 'worktrees', epic, 'demo'), { recursive: true });
    const runtime = agentFor(world.get(AppConfig).env, await world.run(epic), 'plan').runtime;
    await seedSession(world.get(AgentStepRepository), epic, 'plan', { chatId: 'chat-1', runtime });
    const copied = gate();
    const reached = gate();
    let epicThen = '';
    const put = documents.putDocument.bind(documents);
    jest.spyOn(documents, 'putDocument').mockImplementation(async (target, kind, body, ...rest) => {
      const stored = await put(target, kind, body, ...rest);
      if (target.key === epic && kind === 'subtask_questions' && body.includes('approve the picture')) {
        epicThen = (await world.run(epic)).status;
        copied.open();
      }
      return stored;
    });
    const run = world.blocks.run.bind(world.blocks);
    jest.spyOn(world.blocks, 'run').mockImplementation(async (input) => {
      const result = await run(input);
      if (input.step === 'plan' && input.prompt?.includes('Which type are the ids?')) {
        reached.open();
        await copied.passed;
      }
      return result;
    });
    const epicPass = world.step('implement', epic);
    await reached.passed;
    await world.plan(part);
    await epicPass;

    // The picture reached the epic's own questions while the epic was in a pass, with its images and its approver.
    expect(epicThen).toBe('running');
    const item = (await world.items(epic)).find((entry) => entry.parts?.attachments)!;
    expect(item.parts?.attachments).toHaveLength(2);
    expect(item.parts?.approval).toBe('planner');
    expect(item.holder).toBe('backlog');

    // The backlog's planner is asked once and approves it, and the epic's planner never sees the picture.
    decide.block.actions.push({
      action: 'answerRun',
      run: epic,
      answers: [{ kind: 'question', id: item.id, body: 'OK, the look is right.' }],
      source: 'planner',
      reason: 'The look matches the brief.',
    });
    const before = world.flow.launched.length;
    await world.plannerPass();
    expect(
      world.blocks.prompts.filter(
        (launch) => launch.step === 'backlog-plan' && launch.prompt.includes('approve the picture'),
      ),
    ).toHaveLength(1);
    expect(
      world.blocks.prompts.filter((launch) => launch.step === 'plan' && launch.prompt.includes('approve the picture')),
    ).toEqual([]);

    // The backlog's planner's OK is stored as the answer of the epic's copy.
    expect((await world.items(epic)).find((entry) => entry.id === item.id)?.answer).toBe(
      'The planner decided: OK, the look is right.',
    );

    // The epic's pass hands the OK down and starts the part, whose plan goes on with the approved look.
    await world.step('implement', epic);
    expect(world.flow.launched.slice(before)).toContain(part);
    await world.again(part);
    expect((await world.storedPlan(part)).approvedLooks).toHaveLength(1);
    expect((await world.items(epic)).filter((entry) => entry.answer === '')).toEqual([]);
    expect(await documents.latestBody(epic, 'subtask_questions')).toBeFalsy();
  });
});
