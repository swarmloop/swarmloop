import 'reflect-metadata';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { BacklogChatService } from '../api/backlogs/backlog-chat.service';
import { DocumentRepository } from '../history/documents/document.repository';
import { RunRepository } from '../history/runs/run.repository';
import { CommandService } from '../pipeline/commands/command.service';
import { PERSON_RESUME } from '../pipeline/commands/resume-sender';
import { RunNames } from '../steps/shared/reports/run-names';
import { EnvironmentService } from '../environment/environment.service';
import { readEnvironmentConfig } from '../environment/project/config';
import { SCREEN_CAPTURE } from '../steps/shared/screens/screen-capture';
import { ARTIFACTS } from '../steps/contract/artifacts';
import { planFields, withPlan } from '../steps/plan/record';
import { checkDocker } from './check-docker.spec-helpers';
import { createFlowHarness } from './flow-harness';
import type { FakeScreenCapture } from './fakes/fake-screen-capture';
import { BlockAgentRunner } from './result-answer';
import { git, remember } from './runs.spec-helpers';
import { BACKLOG, OWNER, bootMockupFlow, planOf, turnOf } from './mockup-flow.spec-helpers';

const KEY = 'm55';
const HOME = { change: 'new' as const, html: '<html><body>Home</body></html>' };
const SETTINGS = { screen: 'settings', change: 'new' as const, html: '<html><body>Settings</body></html>' };

type Turn = ReturnType<typeof turnOf>;
type World = Awaited<ReturnType<typeof bootMockupFlow>>;

describe('an approved mockup is committed by the run that made it, as its HTML source', () => {
  let world: World;
  afterEach(() => {
    jest.restoreAllMocks();
  });

  /** The person approves what the run holds, in free words in the backlog chat, and the run takes the plan step again. */
  async function approve(runKey: string, words: string, pass: Turn, relay: Turn): Promise<void> {
    await relayAnswer(runKey, words, pass, relay);
    await world.again(runKey);
  }

  /** The person's words reach the run through the planner and the backlog chat; the run is not taken again yet. */
  async function relayAnswer(runKey: string, words: string, pass: Turn, relay: Turn): Promise<void> {
    pass.block.actions.push({ action: 'passQuestion', run: runKey, reason: 'Please look at the mockup.' });
    await world.plannerPass();
    relay.block.actions.push({
      action: 'answerRun',
      run: runKey,
      answers: [{ body: words }],
      source: 'person',
      personMessage: await world.say(words),
      reason: 'The owner answered in the chat.',
    });
    await world.plannerPass();
  }

  it('commits the mockup of a new page as design/mockups/home.html and no picture, then gives a later task it as the reference', async () => {
    const pass = turnOf('Passing it on.');
    const relay = turnOf('Passing on the answer.');
    world = await bootMockupFlow(
      KEY,
      'person',
      { plan: [planOf(HOME), planOf(), planOf()], planner: [pass, relay] },
      { git: true },
    );
    const runs = await world.start(['a', 'home']);

    await world.plan(runs.a);
    await approve(runs.a, 'Looks great, go ahead.', pass, relay);
    expect((await world.run(runs.a)).currentStep).toBe('plan-improve');
    await world.commit(runs.a);

    expect(world.committedPaths(runs.a)).toEqual(['design/mockups/home.html']);
    expect(readFileSync(join(world.tree(runs.a), 'design/mockups/home.html'), 'utf8')).toBe(HOME.html);

    // A later task on the screen starts from the repository the commit made.
    await world.startFrom(runs.home, runs.a);
    await world.plan(runs.home, undefined, ['home']);

    expect(
      world.renders.mockupCalls
        .filter((call) => call.key === runs.home)
        .map((call) => [call.screen, call.kind, call.html]),
    ).toEqual([['home', 'reference', 'design/mockups/home.html']]);
    expect(existsSync(join(world.tree(runs.home), 'design/mockups/home.html'))).toBe(true);
  });

  it('a later run whose plan removes a committed mockup asks nothing, renders nothing and commits the removal', async () => {
    const pass = turnOf('Passing it on.');
    const relay = turnOf('Passing on the answer.');
    world = await bootMockupFlow(
      KEY,
      'person',
      { plan: [planOf(HOME), planOf(), planOf({ change: 'removed' })], planner: [pass, relay] },
      { git: true },
    );
    const runs = await world.start(['a', 'home']);

    await world.plan(runs.a);
    await approve(runs.a, 'Looks great, go ahead.', pass, relay);
    await world.commit(runs.a);

    await world.startFrom(runs.home, runs.a);
    await world.plan(runs.home);

    expect((await world.run(runs.home)).currentStep).toBe('plan-improve');
    expect(world.renders.mockupCalls.filter((call) => call.key === runs.home)).toEqual([]);
    expect(existsSync(join(world.tree(runs.home), 'design/mockups/home.html'))).toBe(false);

    await world.commit(runs.home);
    expect(world.committedPaths(runs.home)).toEqual(['design/mockups/home.html']);
    expect(git(world.tree(runs.home), ['ls-tree', '--name-only', 'HEAD', '--', 'design/mockups/home.html'])).toBe('');
  });

  it('commits only the mockup files of a design task that writes no code', async () => {
    const ask = turnOf('I added a design task for both screens.');
    const pass = turnOf('Passing them on.');
    const relay = turnOf('Passing on the answer.');
    world = await bootMockupFlow(
      KEY,
      'person',
      { plan: [planOf(HOME, SETTINGS), planOf()], planner: [ask, pass, relay] },
      { git: true },
    );
    await world.begin(1);
    ask.block.actions.push({
      action: 'addTasks',
      tasks: [
        {
          id: 'design',
          title: 'Mockups of home and settings',
          description: 'Draw the mockups of the home and settings screens. Write no code.',
          repositories: ['demo'],
          files: ['design/mockups/home.html', 'design/mockups/settings.html', 'DESIGN.md'],
          proof: ['the mockups are approved'],
          milestone: 1,
          covers: ['M1.R1'],
          depends: [],
        },
      ],
      reason: 'The owner asked for mockups.',
    });
    await world.get(BacklogChatService).post(OWNER, BACKLOG, 'Please draw mockups of home and settings.', 'ask');
    await world.plannerPass();
    const { design } = await world.runs();

    await world.plan(design);
    await approve(design, 'Both look right.', pass, relay);
    expect((await world.run(design)).currentStep).toBe('plan-improve');
    await world.commit(design);

    expect(world.committedPaths(design).sort()).toEqual(['design/mockups/home.html', 'design/mockups/settings.html']);
  });

  /** The run's plan drew the home page with an agent's approval: the mockup is in the worktree on its base commit. */
  async function drawnBeforeBranch(): Promise<string> {
    world = await bootMockupFlow(KEY, 'agent', { plan: [planOf(HOME)], planner: [] }, { git: true, branch: true });
    const runs = await world.start(['a']);
    await world.plan(runs.a);
    expect(readFileSync(join(world.tree(runs.a), 'design/mockups/home.html'), 'utf8')).toBe(HOME.html);
    expect(git(world.tree(runs.a), ['branch', '--show-current'])).not.toBe(await branchOf(runs.a));
    return runs.a;
  }

  async function branchOf(runKey: string): Promise<string> {
    return (await world.get(RunNames).branchOf(await world.run(runKey), ['demo']))('demo');
  }

  it('a run whose plan drew a mockup goes through plan-improve, branch and commit, and its branch carries the mockup', async () => {
    const run = await drawnBeforeBranch();
    expect((await world.run(run)).currentStep).toBe('plan-improve');

    await world.step('plan-improve', run);
    expect((await world.run(run)).currentStep).toBe('branch');
    await world.step('branch', run);
    expect((await world.run(run)).currentStep).toBe('implement');
    await world.commit(run);

    const branch = await branchOf(run);
    expect(git(world.tree(run), ['branch', '--show-current'])).toBe(branch);
    expect(git(world.tree(run), ['show', `${branch}:design/mockups/home.html`])).toBe(HOME.html);
    expect(world.committedPaths(run)).toContain('design/mockups/home.html');
  });

  it("a run whose plan redrew its mockup at the person's request goes through branch and commit with the final drawing", async () => {
    const WIDER = '<html><body>Wider</body></html>';
    const FINAL = '<html><body>Darker header</body></html>';
    const turns = [0, 1, 2].map(() => [turnOf('Passing it on.'), turnOf('Passing on the answer.')] as const);
    world = await bootMockupFlow(
      KEY,
      'person',
      {
        plan: [planOf(HOME), planOf({ ...HOME, html: WIDER }), planOf({ ...HOME, html: FINAL }), planOf()],
        planner: turns.flat(),
      },
      { git: true, branch: true },
    );
    const runs = await world.start(['a']);
    await world.plan(runs.a);

    for (const [index, words] of ['Make the card wider.', 'Use a darker header.'].entries()) {
      await relayAnswer(runs.a, words, ...turns[index]);
      // The redrawn mockup is asked later, so it is another ask by the time it was put.
      world.flow.app.clock.advance(60_000);
      await world.again(runs.a);
    }
    await approve(runs.a, 'Looks great, go ahead.', ...turns[2]);
    expect((await world.run(runs.a)).currentStep).toBe('plan-improve');

    await world.step('plan-improve', runs.a);
    expect((await world.run(runs.a)).currentStep).toBe('branch');
    await world.step('branch', runs.a);
    expect((await world.run(runs.a)).currentStep).toBe('implement');
    await world.commit(runs.a);

    const branch = await branchOf(runs.a);
    expect(git(world.tree(runs.a), ['branch', '--show-current'])).toBe(branch);
    expect(git(world.tree(runs.a), ['show', `${branch}:design/mockups/home.html`])).toBe(FINAL);
    expect(world.committedPaths(runs.a)).toContain('design/mockups/home.html');
  });

  it('a run stopped at its branch step with its mockup in the worktree goes on after Resume', async () => {
    const run = await drawnBeforeBranch();
    await remember(world.get(RunRepository), world.get(DocumentRepository), run, 'branch', 'failed');

    // The harness holds the starts of any key but its own; the run drives itself here.
    jest.restoreAllMocks();
    await world.get(CommandService).submit('resume', run, { ...PERSON_RESUME });
    await world.flow.app.pipeline.whenIdle(run);

    const after = await world.run(run);
    expect(after.currentStep).not.toBe('branch');
    expect(after.status).not.toBe('failed');
    expect(git(world.tree(run), ['branch', '--show-current'])).toBe(await branchOf(run));
    expect(readFileSync(join(world.tree(run), 'design/mockups/home.html'), 'utf8')).toBe(HOME.html);
  });
});

describe('a page built from a mockup its plan drew is judged by look, and the mockups folder is the plan’s alone', () => {
  const KEY_LOOK = 'm56';
  const MOCKUP = 'design/mockups/home.html';
  const STRAY = 'design/mockups/settings.html';
  const DRAWN = '<html><body>Home, redrawn</body></html>';
  const manifest = {
    '.swarmloop.json': JSON.stringify({
      version: 1,
      image: 'node:22-bookworm',
      screens: {
        serve: 'npm start',
        url: 'http://localhost:3000',
        pages: [{ name: 'home', path: '/', sizes: [{ width: 20, height: 10 }] }],
      },
    }),
  };

  it('tells implement to compare with the mockup render, returns an edit of another mockup to implement naming the file, and passes once it is put back', async () => {
    const blocks = new BlockAgentRunner();
    const flow = await createFlowHarness(KEY_LOOK, {
      blocks,
      realImplement: 'all',
      realSteps: ['checks'],
      repoFiles: manifest,
      sandboxCalls: checkDocker(() => 0).calls,
    });
    try {
      const app = flow.app.app;
      const check = jest
        .spyOn(app.get(EnvironmentService), 'check')
        .mockResolvedValue({ passed: 1, total: 1, flaky: [] });
      const documents = app.get(DocumentRepository);
      const run = await remember(app.get(RunRepository), documents, KEY_LOOK, 'implement', 'waiting');
      const item = `build the home page from its mockup - files: ${MOCKUP}, web/home/page.tsx - proof: home.spec.ts`;
      const body = (await documents.latestBody(KEY_LOOK, 'requirements')) ?? '';
      await documents.putDocument(
        run,
        'requirements',
        withPlan(body, { ...planFields([item]), decision: 'approve' as const }),
      );
      await documents.putDocument(run, 'check_pages', JSON.stringify(['home']));
      await documents.putDocument(
        run,
        ARTIFACTS.planResult.kind,
        ARTIFACTS.planResult.format({
          summary: [],
          plan: [item],
          questions: [],
          contract: [],
          tasks: [],
          keep: [],
          mockups: [{ screen: 'home', change: 'redesign', html: DRAWN }],
        }),
      );
      // What the plan step left: the mockup it wrote and its render at the page's size.
      mkdirSync(join(flow.tree, 'design/mockups'), { recursive: true });
      writeFileSync(join(flow.tree, MOCKUP), DRAWN);
      const environment = (await readEnvironmentConfig(flow.tree))!;
      await app.get<FakeScreenCapture>(SCREEN_CAPTURE).renderMockup({
        key: KEY_LOOK,
        step: 'plan',
        round: '1',
        tree: flow.tree,
        environment,
        screen: 'home',
        html: MOCKUP,
        kind: 'mockup',
      });

      // Implement edits another approved mockup in its first pass and puts it back in the next.
      const delegate = blocks.run.bind(blocks);
      let passes = 0;
      jest.spyOn(blocks, 'run').mockImplementation((input) => {
        if (input.step === 'implement') {
          passes += 1;
          mkdirSync(dirname(join(flow.tree, 'web/home/page.tsx')), { recursive: true });
          writeFileSync(join(flow.tree, 'web/home/page.tsx'), `export const home = ${passes};\n`);
          if (passes === 1) writeFileSync(join(flow.tree, STRAY), '<html><body>Settings, by hand</body></html>');
          else rmSync(join(flow.tree, STRAY), { force: true });
        }
        return delegate(input);
      });
      await flow.person('resume');

      const implement = blocks.prompts.filter((launch) => launch.step === 'implement');
      const first = `${implement[0]?.prompt}\n${implement[0]?.freshPrompt}`;
      expect(first).toContain('/work/brief/images/plan/1/mockup-home-20x10-light.png');
      expect(first).toContain('correct every visible difference');
      expect(implement[1]?.prompt).toContain(STRAY);
      expect(implement[1]?.prompt).toContain('only a plan writes the mockups folder');
      const done = (await app.get(RunRepository).findRun(KEY_LOOK))!;
      expect(done.attemptsChecks).toBe(1);
      expect(check).toHaveBeenCalledTimes(1);
      expect(existsSync(join(flow.tree, STRAY))).toBe(false);
      expect(readFileSync(join(flow.tree, MOCKUP), 'utf8')).toBe(DRAWN);
    } finally {
      jest.restoreAllMocks();
      await flow.close();
    }
  });
});
