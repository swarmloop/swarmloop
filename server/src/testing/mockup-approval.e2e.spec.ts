import 'reflect-metadata';
import { memorySlot } from './memory-agent-steps';
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { AgentLaunchPrep } from '../agent/launch/prep';
import { AppConfig } from '../config/env/env';
import { testEnv } from '../config/env/env.spec-helpers';
import { BacklogChatService } from '../api/backlogs/backlog-chat.service';
import { DocumentRepository } from '../history/documents/document.repository';
import { ClaudeRuntime } from '../integrations/agent-runtime/claude/claude.runtime';
import { sandboxArgs, type SandboxLaunch } from '../sandbox/launch/launch';
import { BACKLOG, bootMockupFlow, planOf, turnOf } from './mockup-flow.spec-helpers';

const KEY = 'm53';
const QUESTION_TEXT = 'Do you approve the mockup of home? Answer OK, or say what to change.';
const HOME = { change: 'new' as const, html: '<html><body>Home</body></html>' };

type World = Awaited<ReturnType<typeof bootMockupFlow>>;

describe('a new page waits for the OK of its mockup through the one question path', () => {
  let world: World;
  afterEach(() => {
    jest.restoreAllMocks();
  });

  /** The question the run holds for its backlog planner: its text and its approval. */
  async function held(runKey: string) {
    const item = (await world.items(runKey)).at(-1)!;
    return { item, parts: item.parts };
  }

  /** The docker arguments of the step's real launch, through the real mount guard, which the test app's sandbox stub never runs. */
  function launchArgs(runKey: string, step: string): string[] {
    const root = world.flow.app.root;
    const prep = new AgentLaunchPrep(new AppConfig(testEnv({ SWARMLOOP_ROOT: root })));
    const workMount = { hostPath: world.tree(runKey), containerPath: '/work/demo' };
    const launch = prep.prepare(
      {
        prompt: 'short',
        workspace: workMount.hostPath,
        outputFile: join(root, 'out.txt'),
        sessionFile: memorySlot(),
        runtime: 'claude',
        model: 'claude-sonnet-5-5',
        agentCalls: 0,
        spentUsd: 0,
        resumeChatId: null,
        runKey,
        step,
        attemptId: 'attempt-1',
        mounts: [workMount],
        tools: 'write',
      },
      new ClaudeRuntime(),
      false,
    );
    const sandbox: SandboxLaunch = {
      runtime: 'claude',
      runKey,
      step,
      attemptId: 'attempt-1',
      mounts: [workMount, ...launch.mounts],
      workRoots: [join(root, 'worktrees')],
      emptyWork: join(root, 'data', 'empty-work'),
      allowHosts: [],
      command: ['claude', ...launch.args],
      userId: launch.userId,
      statePath: launch.statePath,
    };
    return sandboxArgs(sandbox, '/Users/dev', '');
  }

  it('shows the person the image in the backlog chat, takes their words as the OK, and lets another task go on', async () => {
    const pass = turnOf('Passing it on.');
    const relay = turnOf('Passing on the answer.');
    world = await bootMockupFlow(KEY, 'person', { plan: [planOf(HOME), planOf(), planOf()], planner: [pass, relay] });
    const runs = await world.start(['a', 'b']);

    await world.plan(runs.a);
    const { item, parts } = await held(runs.a);
    expect((await world.state(runs.a)).reason?.code).toBe('ASKS_PLANNER');
    expect(parts).toMatchObject({ decide: QUESTION_TEXT, approval: 'person' });
    expect(parts?.attachments?.map((file) => file.name)).toEqual(['mockup-home-20x10.png']);

    // Another task of the backlog goes on while the first waits for its OK.
    await world.plan(runs.b);
    expect((await world.run(runs.b)).currentStep).toBe('plan-improve');

    pass.block.actions.push({
      action: 'passQuestion',
      run: runs.a,
      question: item.id,
      reason: `Please look at the mockup of ${runs.a}.`,
    });
    await world.plannerPass();
    const chat = await world.get(BacklogChatService).chat(BACKLOG);
    const passed = chat.messages.find((message) => message.kind === 'info');
    expect(passed?.attachments?.map((file) => file.name)).toEqual([`${runs.a}-plan-1-mockup-home-20x10.png`]);
    expect(passed?.attachments?.[0].path).toContain('/attachments/');
    expect((await world.state(runs.a)).reason?.code).toBe('NEEDS_ANSWERS');

    relay.block.actions.push({
      action: 'answerRun',
      run: runs.a,
      answers: [{ body: 'Looks great, go ahead.' }],
      source: 'person',
      personMessage: await world.say('Looks great, go ahead.'),
      reason: 'The owner approved it in the chat.',
    });
    await world.plannerPass();
    expect(await world.get(DocumentRepository).latestBody(runs.a, 'answers')).toContain(
      'The person answered: Looks great, go ahead.',
    );

    await world.again(runs.a);
    expect((await world.run(runs.a)).currentStep).toBe('plan-improve');
    expect(readFileSync(join(world.tree(runs.a), 'design/mockups/home.html'), 'utf8')).toBe(HOME.html);
    const last = world.blocks.prompts.filter((launch) => launch.step === 'plan').at(-1);
    expect(last?.prompt).toContain('Looks great, go ahead.');
  });

  it('redraws the mockup when the words ask for changes and asks again, over the new image', async () => {
    const pass = turnOf('Passing it on.');
    const relay = turnOf('Passing on the answer.');
    world = await bootMockupFlow(KEY, 'person', {
      plan: [planOf(HOME), planOf({ ...HOME, html: '<html><body>Wider</body></html>' })],
      planner: [pass, relay],
    });
    const runs = await world.start(['a']);
    await world.plan(runs.a);
    const first = await held(runs.a);
    pass.block.actions.push({ action: 'passQuestion', run: runs.a, question: first.item.id, reason: 'Please look.' });
    await world.plannerPass();
    relay.block.actions.push({
      action: 'answerRun',
      run: runs.a,
      answers: [{ body: 'Make the card wider.' }],
      source: 'person',
      personMessage: await world.say('Make the card wider.'),
      reason: 'The owner asked for changes.',
    });
    await world.plannerPass();

    // The redrawn mockup is asked later, so it is another ask by the time it was put.
    world.flow.app.clock.advance(60_000);
    await world.again(runs.a);

    expect(readFileSync(join(world.tree(runs.a), 'design/mockups/home.html'), 'utf8')).toContain('Wider');
    const asked = await held(runs.a);
    expect((await world.run(runs.a)).currentStep).toBe('plan');
    expect(await world.items(runs.a)).toHaveLength(1);
    expect((await world.state(runs.a)).reason?.code).toBe('ASKS_PLANNER');
    expect(asked.item.id).not.toBe(first.item.id);
    expect(asked.parts?.attachments?.[0].path).toContain('/plan/2/');
    expect(first.parts?.attachments?.[0].path).toContain('/plan/1/');
  });

  it('lets the backlog planner approve a mockup of its own approval, and never asks the person', async () => {
    const approve = turnOf('Approved.');
    world = await bootMockupFlow(KEY, 'planner', { plan: [planOf(HOME), planOf()], planner: [approve] });
    const runs = await world.start(['a']);
    await world.plan(runs.a);
    const { item, parts } = await held(runs.a);
    expect(parts?.approval).toBe('planner');
    approve.block.actions.push({
      action: 'answerRun',
      run: runs.a,
      answers: [{ kind: 'question', id: item.id, body: 'OK, it follows the design rules.' }],
      source: 'planner',
      reason: 'It follows the design rules and the existing screens.',
    });

    await world.plannerPass();

    expect(await world.get(DocumentRepository).latestBody(runs.a, 'passed_on')).toBeNull();
    const chat = await world.get(BacklogChatService).chat(BACKLOG);
    expect(chat.messages.flatMap((message) => message.attachments ?? [])).toEqual([]);
    expect((await world.state(runs.a)).reason?.code).not.toBe('NEEDS_ANSWERS');
    await world.again(runs.a);
    expect((await world.run(runs.a)).currentStep).toBe('plan-improve');
  });

  it('asks nobody for a mockup when the project lets the agent decide', async () => {
    world = await bootMockupFlow(KEY, 'agent', { plan: [planOf(HOME)], planner: [] });
    const runs = await world.start(['a']);

    await world.plan(runs.a);

    expect((await world.run(runs.a)).currentStep).toBe('plan-improve');
    expect(await world.items(runs.a)).toEqual([]);
    expect(existsSync(join(world.tree(runs.a), 'design/mockups/home.html'))).toBe(true);
  });

  it('a run whose plan drew a mockup goes on through plan-improve, and its launch mounts the images read only', async () => {
    world = await bootMockupFlow(KEY, 'agent', { plan: [planOf(HOME)], planner: [] });
    const runs = await world.start(['a']);

    await world.plan(runs.a);

    expect((await world.run(runs.a)).currentStep).toBe('plan-improve');
    const mounts = launchArgs(runs.a, 'plan-improve').filter((arg) => arg.includes('dst=/work/brief/images'));
    expect(mounts).toEqual([
      expect.stringMatching(/^type=bind,src=.+\/images,dst=\/work\/brief\/images,readonly=true$/),
    ]);
  });

  it('gives a later task on the screen its approved mockup as the reference', async () => {
    world = await bootMockupFlow(KEY, 'person', { plan: [planOf()], planner: [] });
    const runs = await world.start(['a']);

    await world.plan(runs.a, { 'design/mockups/home.html': HOME.html }, ['home']);

    expect((await world.run(runs.a)).currentStep).toBe('plan-improve');
    expect(world.renders.mockupCalls.map((call) => [call.screen, call.kind, call.html])).toEqual([
      ['home', 'reference', 'design/mockups/home.html'],
    ]);
  });
});
