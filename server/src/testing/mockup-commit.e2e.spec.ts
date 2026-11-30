import 'reflect-metadata';
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { BacklogChatService } from '../api/backlogs/backlog-chat.service';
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
    await world.plan(runs.home);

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
});
