import 'reflect-metadata';
import { memorySlot } from './memory-agent-steps';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { AgentLaunchPrep } from '../agent/launch/prep';
import { AppConfig } from '../config/env/env';
import { testEnv } from '../config/env/env.spec-helpers';
import { StreamableFile } from '@nestjs/common';
import { FilesController } from '../api/files/files.controller';
import { ReportPasses } from '../api/files/report-passes';
import { RunFiles } from '../api/files/run-files';
import { AuthService } from '../auth/sessions/auth.service';
import { Clock } from '../core/clock';
import { AttachmentStore } from '../history/files/attachment-store';
import { RunRepository } from '../history/runs/run.repository';
import { BacklogChatService } from '../api/backlogs/backlog-chat.service';
import { DocumentRepository } from '../history/documents/document.repository';
import { checkFilesDir, imagesDir } from '../history/files/run-paths';
import { ClaudeRuntime } from '../integrations/agent-runtime/claude/claude.runtime';
import { sandboxArgs, type SandboxLaunch } from '../sandbox/launch/launch';
import { planFields, withPlan } from '../steps/plan/record';
import { PlanChatStore } from '../history/backlog/plan-chat.store';
import { RunQueriesService } from '../api/run-queries/run-queries.service';
import { askedPictures } from '../contract/backlog/plan-chat';
import { BACKLOG, asksAgain, bootPictureFlow, planOf, turnOf } from './picture-flow.spec-helpers';
import { git } from './runs.spec-helpers';

const KEY = 'm53';
const QUESTION_TEXT = 'Do you approve the picture of home? Answer OK, or say what to change.';
const TWO_QUESTION_TEXT = [
  'Do you approve these pictures?',
  '- home',
  '- settings',
  'Answer OK to approve them all, or name each picture to change and say what to change.',
].join('\n');
const HOME = { html: '<html><body>Home</body></html>' };
const WIDER = { html: '<html><body>Wider</body></html>' };
const MENU = { html: '<html><body>Menu open</body></html>' };
/** The approved look of the state `menu-open` of `home`, as the stored plan result names it, and its copied picture. */
const MENU_PICTURE = 'drawn-home--menu-open-20x10-light.png';
const MENU_LOOK = {
  page: 'home',
  state: 'menu-open',
  picture: `/work/brief/attachments/${MENU_PICTURE}`,
  scheme: 'light',
  width: 20,
  height: 10,
};
/** The state screenshot of the menu, in the check files of the run's first checks round, where the browser test keeps it. */
const MENU_SHOT = '/work/brief/images/check-files/2/demo/1/looks/home/menu-open-20x10-light.png';
/** The approved look of the page `home` the fake renderer's one size and scheme give, as the stored plan result names it. */
const HOME_LOOK = {
  page: 'home',
  picture: '/work/brief/attachments/drawn-home-20x10-light.png',
  scheme: 'light',
  width: 20,
  height: 10,
};

type World = Awaited<ReturnType<typeof bootPictureFlow>>;

describe('a new page waits for the OK of its picture through the one question path', () => {
  let world: World;
  afterEach(() => {
    jest.restoreAllMocks();
  });

  /** The question the run holds for its backlog planner: its text and its approval. */
  async function held(runKey: string) {
    const item = (await world.items(runKey)).at(-1)!;
    return { item, parts: item.parts };
  }

  /** What the pictures' route gives for a file path, as a signed-in person asks it: the file, or a refusal. */
  function loads(path: string): Promise<StreamableFile> {
    const app = world.flow.app.app;
    const controller = new FilesController(
      app.get(AppConfig),
      new RunFiles(app.get(AppConfig), app.get(RunRepository), app.get(AttachmentStore)),
      app.get(AuthService),
      new ReportPasses(app.get(Clock)),
    );
    const [owner, folder, ...name] = path.replace(/^\/files\//, '').split('/');
    const request = { headers: world.flow.app.auth } as unknown as Parameters<FilesController['serve']>[3];
    return controller.serve(owner, folder, name, request, { cookie: jest.fn() } as never);
  }

  /** The folder of the run's images on disk, where its drawn HTML and renders are kept. */
  function imagesOf(runKey: string): string {
    return imagesDir(new AppConfig(testEnv({ SWARMLOOP_ROOT: world.flow.app.root })), runKey);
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
    world = await bootPictureFlow(KEY, 'person', {
      plan: [planOf(HOME), planOf(), planOf()],
      planner: [pass, relay],
    });
    const runs = await world.start(['a', 'b']);

    await world.plan(runs.a);
    const { item, parts } = await held(runs.a);
    expect((await world.state(runs.a)).reason?.code).toBe('ASKS_PLANNER');
    expect(parts).toMatchObject({ decide: QUESTION_TEXT, approval: 'person' });
    expect(parts?.attachments?.map((file) => file.name)).toEqual([
      'drawing-home-20x10-light.png',
      'home-20x10-light.png',
    ]);

    // Another task of the backlog goes on while the first waits for its OK.
    await world.plan(runs.b);
    expect((await world.run(runs.b)).currentStep).toBe('plan-improve');

    pass.block.actions.push({
      action: 'passQuestion',
      run: runs.a,
      question: item.id,
      reason: `Please look at the picture of ${runs.a}.`,
    });
    await world.plannerPass();
    const chat = await world.get(BacklogChatService).chat(BACKLOG);
    const passed = chat.messages.find((message) => message.kind === 'info');
    expect(passed?.attachments?.map((file) => file.name)).toEqual([
      `${runs.a}-plan-1-drawing-home-20x10-light.png`,
      `${runs.a}-plan-baseline-home-20x10-light.png`,
    ]);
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
    expect(world.attached(runs.a)).toEqual(['drawn-home-20x10-light.png']);
    expect((await world.storedPlan(runs.a)).approvedLooks).toEqual([HOME_LOOK]);
    expect(readFileSync(join(imagesOf(runs.a), 'plan', '1', 'home.html'), 'utf8')).toBe(HOME.html);
    expect(readdirSync(world.tree(runs.a)).filter((name) => name.endsWith('.html'))).toEqual([]);
    const last = world.blocks.prompts.filter((launch) => launch.step === 'plan').at(-1);
    expect(last?.prompt).toContain('Looks great, go ahead.');
  });

  it('redraws the picture when the words ask for changes and asks again, over the new image', async () => {
    const pass = turnOf('Passing it on.');
    const relay = turnOf('Passing on the answer.');
    world = await bootPictureFlow(KEY, 'person', {
      plan: [planOf(HOME), planOf(), planOf(WIDER), planOf()],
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

    // The redrawn picture is asked later, so it is another ask by the time it was put.
    world.flow.app.clock.advance(60_000);
    await world.again(runs.a);

    expect(readFileSync(join(imagesOf(runs.a), 'plan', '2', 'home.html'), 'utf8')).toContain('Wider');
    const asked = await held(runs.a);
    expect((await world.run(runs.a)).currentStep).toBe('plan');
    expect(await world.items(runs.a)).toHaveLength(1);
    expect((await world.state(runs.a)).reason?.code).toBe('ASKS_PLANNER');
    expect(asked.item.id).not.toBe(first.item.id);
    expect(asked.parts?.attachments?.[0].path).toContain('/plan/2/');
    expect(first.parts?.attachments?.[0].path).toContain('/plan/1/');
  });

  it('asks the pictures again when the answer is a question, with the same pictures and approver, and an OK then approves them', async () => {
    const EXPLANATION = 'The colour is the design rule for cards; here are the same pictures again.';
    const pass = [turnOf('Passing it on.'), turnOf('Passing it on.'), turnOf('Passing it on.')];
    const relay = [turnOf('Relaying.'), turnOf('Relaying.'), turnOf('Relaying.')];
    const refuse = turnOf('Approving it myself.');
    world = await bootPictureFlow(KEY, 'person', {
      // The first visit sees its renders and answers again; a visit that asks again draws nothing.
      plan: [planOf(HOME), planOf(), asksAgain(EXPLANATION), asksAgain(EXPLANATION), planOf()],
      planner: [pass[0], relay[0], refuse, pass[1], relay[1], pass[2], relay[2]],
    });
    const runs = await world.start(['a']);
    const answerWith = async (index: number, body: string) => {
      const { item } = await held(runs.a);
      pass[index].block.actions.push({ action: 'passQuestion', run: runs.a, question: item.id, reason: 'Look.' });
      await world.plannerPass();
      relay[index].block.actions.push({
        action: 'answerRun',
        run: runs.a,
        answers: [{ body }],
        source: 'person',
        personMessage: await world.say(body),
        reason: 'The owner answered.',
      });
      await world.plannerPass();
    };
    const names = (parts: Awaited<ReturnType<typeof held>>['parts']) => parts?.attachments?.map((file) => file.label);

    await world.plan(runs.a);
    const first = await held(runs.a);
    expect(names(first.parts)).toEqual(['New look: home, phone, light', 'Now: home, phone, light']);
    await answerWith(0, 'Why is the card blue?');

    // The agent asks again; a new visit is a new event, so the same pictures are a new ask.
    world.flow.app.clock.advance(60_000);
    await world.again(runs.a);
    const second = await held(runs.a);
    expect(second.parts?.decide).toBe(`${QUESTION_TEXT}\n\n${EXPLANATION}`);
    expect(second.parts?.approval).toBe('person');
    expect(second.parts?.attachments).toEqual(first.parts?.attachments);
    expect(second.item.id).not.toBe(first.item.id);

    // The backlog planner cannot answer a picture the person approves.
    refuse.block.actions.push({
      action: 'answerRun',
      run: runs.a,
      answers: [{ kind: 'question', id: second.item.id, body: 'OK.' }],
      source: 'planner',
      reason: 'It follows the rules.',
    });
    await world.plannerPass();
    expect((await held(runs.a)).item.id).toBe(second.item.id);
    expect(await world.get(DocumentRepository).latestBody(runs.a, 'answers')).not.toContain('The planner decided');
    expect((await world.run(runs.a)).currentStep).toBe('plan');

    await answerWith(1, 'Still, why blue?');
    world.flow.app.clock.advance(60_000);
    await world.again(runs.a);
    const third = await held(runs.a);
    expect(third.parts?.decide).toBe(second.parts?.decide);
    expect(third.parts?.attachments).toEqual(second.parts?.attachments);
    expect(third.item.id).not.toBe(second.item.id);
    expect((await world.run(runs.a)).currentStep).toBe('plan');

    await answerWith(2, 'OK, go ahead.');
    world.flow.app.clock.advance(60_000);
    await world.again(runs.a);
    expect((await world.run(runs.a)).currentStep).toBe('plan-improve');
    expect((await world.storedPlan(runs.a)).approvedLooks).toEqual([HOME_LOOK]);

    // The answered asks keep their pictures in the run's conversation, each loads, and the flow view leaves them out.
    const asked = askedPictures(await world.get(PlanChatStore).read(runs.a)).flat();
    expect(asked.length).toBeGreaterThan(0);
    for (const file of asked) await expect(loads(file.path!)).resolves.toBeInstanceOf(StreamableFile);
    const shown = (await world.get(RunQueriesService).flow(runs.a)).files?.images.map(({ path }) => path) ?? [];
    for (const file of asked) expect(shown).not.toContain(file.path);
    // Each answered ask was passed on, and its line in the backlog chat still holds its two pictures, which load.
    const chat = await world.get(BacklogChatService).chat(BACKLOG);
    const lines = chat.messages.filter((message) => message.kind === 'info' && message.attachments?.length);
    expect(lines.map((message) => message.attachments?.length)).toEqual([2, 2, 2]);
    for (const file of lines.flatMap((message) => message.attachments ?? [])) {
      await expect(loads(file.path!)).resolves.toBeInstanceOf(StreamableFile);
    }
  });

  it('asks one question for two pictures, and one OK approves both', async () => {
    const pass = turnOf('Passing it on.');
    const relay = turnOf('Passing on the answer.');
    world = await bootPictureFlow(KEY, 'person', {
      plan: [planOf(HOME, { ...HOME, page: 'settings' }), planOf()],
      planner: [pass, relay],
    });
    const runs = await world.start(['a']);
    await world.plan(runs.a, ['home', 'settings']);

    const { item, parts } = await held(runs.a);
    expect(await world.items(runs.a)).toHaveLength(1);
    expect(parts?.decide).toBe(TWO_QUESTION_TEXT);
    expect(parts?.attachments?.map((file) => file.name)).toEqual([
      'drawing-home-20x10-light.png',
      'home-20x10-light.png',
      'drawing-settings-20x10-light.png',
      'settings-20x10-light.png',
    ]);

    pass.block.actions.push({ action: 'passQuestion', run: runs.a, question: item.id, reason: 'Please look.' });
    await world.plannerPass();
    relay.block.actions.push({
      action: 'answerRun',
      run: runs.a,
      answers: [{ body: 'OK' }],
      source: 'person',
      personMessage: await world.say('OK'),
      reason: 'The owner approved both.',
    });
    await world.plannerPass();
    await world.again(runs.a);

    expect((await world.run(runs.a)).currentStep).toBe('plan-improve');
    expect(await world.items(runs.a)).toHaveLength(1);
    expect((await held(runs.a)).item.answer).toBe('The person answered: OK');
    expect(world.attached(runs.a)).toEqual(['drawn-home-20x10-light.png', 'drawn-settings-20x10-light.png']);
  });

  it('asks again only for the picture an answer names to change', async () => {
    const pass = turnOf('Passing it on.');
    const relay = turnOf('Passing on the answer.');
    world = await bootPictureFlow(KEY, 'person', {
      plan: [planOf(HOME, { ...HOME, page: 'settings' }), planOf(), planOf(WIDER), planOf()],
      planner: [pass, relay],
    });
    const runs = await world.start(['a']);
    await world.plan(runs.a, ['home', 'settings']);
    const first = await held(runs.a);
    pass.block.actions.push({ action: 'passQuestion', run: runs.a, question: first.item.id, reason: 'Please look.' });
    await world.plannerPass();
    relay.block.actions.push({
      action: 'answerRun',
      run: runs.a,
      answers: [{ body: 'Make home wider, settings is fine.' }],
      source: 'person',
      personMessage: await world.say('Make home wider, settings is fine.'),
      reason: 'The owner asked for a change to home.',
    });
    await world.plannerPass();

    world.flow.app.clock.advance(60_000);
    await world.again(runs.a);

    const asked = await held(runs.a);
    expect(await world.items(runs.a)).toHaveLength(1);
    expect(asked.item.id).not.toBe(first.item.id);
    expect(asked.parts?.decide).toBe(QUESTION_TEXT);
    expect(asked.parts?.attachments?.map((file) => file.name)).toEqual([
      'drawing-home-20x10-light.png',
      'home-20x10-light.png',
    ]);
    expect(asked.parts?.attachments?.[0].path).toContain('/plan/2/');
  });

  it('asks the picture a coverage correction draws before the plan is done', async () => {
    const uncovered = { block: { ...(planOf() as { block: object }).block, covers: [[]] } };
    world = await bootPictureFlow(KEY, 'person', { plan: [uncovered, planOf(HOME)], planner: [] });
    const runs = await world.start(['a']);
    await world.plan(runs.a);

    const { parts } = await held(runs.a);
    expect(parts?.decide).toBe(QUESTION_TEXT);
    expect(parts?.attachments?.map((file) => file.name)).toEqual([
      'drawing-home-20x10-light.png',
      'home-20x10-light.png',
    ]);
    expect((await world.run(runs.a)).currentStep).toBe('plan');
  });

  it('keeps a drawing a coverage correction makes beside the one already shown, and an OK approves both', async () => {
    const uncovered = { block: { ...(planOf() as { block: object }).block, covers: [[]] } };
    const [pass, pass2] = [turnOf('Passing it on.'), turnOf('Passing it on.')];
    const [relay, relay2] = [turnOf('Relaying.'), turnOf('Relaying.')];
    world = await bootPictureFlow(KEY, 'person', {
      // The second visit redraws nothing and leaves a requirement uncovered; its correction draws a state of home.
      plan: [planOf(HOME), planOf(), uncovered, planOf({ state: 'menu-open', html: MENU.html }), planOf()],
      planner: [pass, relay, pass2, relay2],
    });
    const runs = await world.start(['a']);
    await world.plan(runs.a);
    const { item } = await held(runs.a);
    pass.block.actions.push({ action: 'passQuestion', run: runs.a, question: item.id, reason: 'Look.' });
    await world.plannerPass();
    relay.block.actions.push({
      action: 'answerRun',
      run: runs.a,
      answers: [{ body: 'OK, and add the open menu.' }],
      source: 'person',
      personMessage: await world.say('OK, and add the open menu.'),
      reason: 'The owner answered.',
    });
    await world.plannerPass();
    world.flow.app.clock.advance(60_000);
    await world.again(runs.a);

    expect((await held(runs.a)).parts?.attachments?.map((file) => file.label)).toEqual([
      'New look: home, menu-open, phone, light',
    ]);
    const open = await held(runs.a);
    pass2.block.actions.push({ action: 'passQuestion', run: runs.a, question: open.item.id, reason: 'Look.' });
    await world.plannerPass();
    relay2.block.actions.push({
      action: 'answerRun',
      run: runs.a,
      answers: [{ body: 'OK.' }],
      source: 'person',
      personMessage: await world.say('OK.'),
      reason: 'The owner approved it.',
    });
    await world.plannerPass();
    await world.again(runs.a);

    expect((await world.storedPlan(runs.a)).approvedLooks?.map((look) => look.state)).toEqual(
      expect.arrayContaining([undefined, 'menu-open']),
    );
  });

  it('lets the backlog planner approve a picture of its own approval, and never asks the person', async () => {
    const approve = turnOf('Approved.');
    world = await bootPictureFlow(KEY, 'planner', { plan: [planOf(HOME), planOf()], planner: [approve] });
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

  it('asks nobody for a picture when the project lets the agent decide, and keeps the HTML out of the worktree', async () => {
    world = await bootPictureFlow(KEY, 'agent', { plan: [planOf(HOME), planOf()], planner: [] });
    const runs = await world.start(['a']);

    await world.plan(runs.a);

    expect((await world.run(runs.a)).currentStep).toBe('plan-improve');
    expect(await world.items(runs.a)).toEqual([]);
    expect(world.attached(runs.a)).toEqual(['drawn-home-20x10-light.png']);
    expect((await world.storedPlan(runs.a)).approvedLooks).toEqual([HOME_LOOK]);
    expect(existsSync(join(imagesOf(runs.a), 'plan', '1', 'home.html'))).toBe(true);
    expect(readdirSync(world.tree(runs.a)).filter((name) => name.endsWith('.html'))).toEqual([]);
  });

  it('commits a plan that drew a picture without its HTML in the branch', async () => {
    world = await bootPictureFlow(KEY, 'agent', { plan: [planOf(HOME), planOf()], planner: [] }, { git: true });
    const runs = await world.start(['a']);
    await world.plan(runs.a);
    const tree = world.tree(runs.a);
    // The worktree itself holds no drawing, so a commit could not carry one.
    expect(readdirSync(tree).filter((name) => name.endsWith('.html'))).toEqual([]);

    await world.commit(runs.a);

    const branch = git(tree, ['ls-tree', '-r', '--name-only', 'HEAD']).split('\n');
    expect(branch.filter((path) => path.endsWith('.html'))).toEqual([]);
    expect(existsSync(join(imagesOf(runs.a), 'plan', '1', 'home.html'))).toBe(true);
  });

  it('a run whose plan drew a picture goes on through plan-improve, and its launch mounts the images read only', async () => {
    world = await bootPictureFlow(KEY, 'agent', { plan: [planOf(HOME), planOf()], planner: [] });
    const runs = await world.start(['a']);

    await world.plan(runs.a);

    expect((await world.run(runs.a)).currentStep).toBe('plan-improve');
    const mounts = launchArgs(runs.a, 'plan-improve').filter((arg) => arg.includes('dst=/work/brief/images'));
    expect(mounts).toEqual([
      expect.stringMatching(/^type=bind,src=.+\/images,dst=\/work\/brief\/images,readonly=true$/),
    ]);
  });

  it('a picture the plan drew of a state goes on through implement, the checks and the reviewer, with its state screenshot', async () => {
    const pass = turnOf('Passing it on.');
    const relay = turnOf('Passing on the answer.');
    world = await bootPictureFlow(
      KEY,
      'person',
      { plan: [planOf({ state: 'menu-open', html: MENU.html }), planOf()], planner: [pass, relay] },
      { review: true },
    );
    const runs = await world.start(['a']);
    const run = runs.a;

    await world.plan(run);
    const { item } = await held(run);
    pass.block.actions.push({ action: 'passQuestion', run, question: item.id, reason: 'Please look.' });
    await world.plannerPass();
    relay.block.actions.push({
      action: 'answerRun',
      run,
      answers: [{ body: 'Looks great, go ahead.' }],
      source: 'person',
      personMessage: await world.say('Looks great, go ahead.'),
      reason: 'The owner approved it in the chat.',
    });
    await world.plannerPass();
    await world.again(run);
    await world.again(run);
    expect((await world.storedPlan(run)).approvedLooks).toEqual([MENU_LOOK]);
    expect(world.attached(run)).toEqual([MENU_PICTURE]);

    const shotOf = (attempt: number) =>
      join(
        checkFilesDir(world.get(AppConfig), run),
        String(attempt),
        'demo',
        '1',
        'looks',
        'home',
        'menu-open-20x10-light.png',
      );

    // The person approves the plan, which the implement step needs to start.
    const documents = world.get(DocumentRepository);
    const requirements = (await documents.latestBody(run, 'requirements')) ?? '';
    const plan = {
      ...planFields(['build the home page - files: web/a/page.tsx - proof: a.spec.ts']),
      decision: 'approve' as const,
    };
    await documents.putDocument(await world.run(run), 'requirements', withPlan(requirements, plan));

    // The implement agent changes the file of its task on every pass, as an agent does, before its pass is taken.
    const delegate = world.blocks.run.bind(world.blocks);
    let passes = 0;
    jest.spyOn(world.blocks, 'run').mockImplementation((input) => {
      if (input.step === 'implement') {
        mkdirSync(dirname(join(world.tree(run), 'web/a/page.tsx')), { recursive: true });
        writeFileSync(join(world.tree(run), 'web/a/page.tsx'), `export const page = ${(passes += 1)};\n`);
      }
      return delegate(input);
    });
    await world.step('implement', run);
    const first = world.blocks.prompts.filter((launch) => launch.step === 'implement').at(-1);
    expect(first?.prompt).toContain(
      `- home, menu-open, 20x10, light: approved picture /work/brief/attachments/${MENU_PICTURE}; no screenshot in the latest checks round`,
    );

    // The first round has no state screenshot in its check files, so the look fails and names the file.
    await world.step('checks', run);
    const issues = JSON.parse((await world.get(DocumentRepository).latestBody(run, 'issues')) ?? '[]');
    expect(issues[0]?.body).toContain('looks/home/menu-open-20x10-light.png is missing');
    expect((await world.run(run)).currentStep).toBe('implement');

    // The browser test saves the state's screenshot in the check files of the next round, so the look passes.
    mkdirSync(dirname(shotOf(2)), { recursive: true });
    writeFileSync(shotOf(2), 'png');
    await world.step('implement', run);
    const second = world.blocks.prompts.filter((launch) => launch.step === 'implement').at(-1);
    expect(second?.prompt).toContain(
      `- home, menu-open, 20x10, light: approved picture /work/brief/attachments/${MENU_PICTURE}; screenshot ${MENU_SHOT}`,
    );
    await world.step('checks', run);
    expect((await world.run(run)).currentStep).toBe('code-review');
    expect((await world.storedPlan(run)).approvedLooks).toEqual([MENU_LOOK]);

    await world.step('code-review', run);
    const reviewer = world.blocks.prompts.find((launch) => launch.step === 'code-review-requirements');
    expect(reviewer?.prompt).toContain(
      `- home, menu-open, 20x10, light: ${MENU_SHOT} against the approved picture /work/brief/attachments/${MENU_PICTURE}`,
    );
  });
});
