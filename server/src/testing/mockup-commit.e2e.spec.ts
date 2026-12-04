import 'reflect-metadata';
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { BacklogChatService } from '../api/backlogs/backlog-chat.service';
import { DocumentRepository } from '../history/documents/document.repository';
import { RunRepository } from '../history/runs/run.repository';
import { CommandService } from '../pipeline/commands/command.service';
import { PERSON_RESUME } from '../pipeline/commands/resume-sender';
import { RunNames } from '../steps/shared/reports/run-names';
import { git, remember } from './runs.spec-helpers';
import { BACKLOG, OWNER, bootMockupFlow, planOf, turnOf } from './mockup-flow.spec-helpers';

const KEY = 'm55';
const HOME = { change: 'new' as const, html: '<html><body>Home</body></html>' };
const SETTINGS = { screen: 'settings', change: 'new' as const, html: '<html><body>Settings</body></html>' };

type Turn = ReturnType<typeof turnOf>;
type World = Awaited<ReturnType<typeof bootMockupFlow>>;

describe('an approved mockup is committed by the run that made it, as its HTML source', () => {
  let world: World;
  afterEach(() => world.close());

  /** The person approves what the run holds, in free words in the backlog chat, and the run takes the plan step again. */
  async function approve(runKey: string, words: string, pass: Turn, relay: Turn): Promise<void> {
    pass.block.actions.push({ action: 'passQuestion', run: runKey, reason: 'Please look at the mockup.' });
    await world.plannerPass();
    relay.block.actions.push({
      action: 'answerRun',
      run: runKey,
      answers: [{ body: words }],
      reason: 'The owner approved it in the chat.',
    });
    await world.get(BacklogChatService).post(OWNER, BACKLOG, words, 'ok');
    await world.plannerPass();
    await world.again(runKey);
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
