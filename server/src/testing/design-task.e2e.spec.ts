import 'reflect-metadata';
import { readFileSync } from 'fs';
import { join } from 'path';
import { BacklogChatService } from '../api/backlogs/backlog-chat.service';
import { BacklogRepository } from '../history/backlog/backlog.repository';
import { BACKLOG, OWNER, bootMockupFlow, planOf, turnOf } from './mockup-flow.spec-helpers';

const KEY = 'm54';
const MOCKUPS = ['design/mockups/home.html', 'design/mockups/settings.html'];

describe('a person asks the backlog planner for mockups of two screens', () => {
  let world: Awaited<ReturnType<typeof bootMockupFlow>>;
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('adds a design task with no code, whose run draws them, and they are approved and kept in the run files', async () => {
    const ask = turnOf('I added a design task for both screens.');
    const pass = turnOf('Passing them on.');
    const relay = turnOf('Passing on the answer.');
    const drawings = [
      { screen: 'home', change: 'new' as const, html: '<html><body>Home</body></html>' },
      { screen: 'settings', change: 'new' as const, html: '<html><body>Settings</body></html>' },
    ];
    world = await bootMockupFlow(KEY, 'person', {
      plan: [planOf(...drawings), planOf()],
      planner: [ask, pass, relay],
    });
    await world.begin(1);
    ask.block.actions.push({
      action: 'addTasks',
      tasks: [
        {
          id: 'design',
          title: 'Mockups of home and settings',
          description: 'Draw the mockups of the home and settings screens. Write no code.',
          repositories: ['demo'],
          files: [...MOCKUPS, 'DESIGN.md'],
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
    const backlog = (await world.get(BacklogRepository).findBacklog(BACKLOG))!;
    const [task] = await world.get(BacklogRepository).tasks(backlog.id as number);
    expect(task).toMatchObject({ slug: 'design', files: [...MOCKUPS, 'DESIGN.md'] });
    const { design } = await world.runs();

    await world.plan(design);
    const questions = await world.items(design);
    expect(questions.map((item) => item.parts?.approval)).toEqual(['person', 'person']);
    expect(questions.map((item) => item.parts?.attachments?.[0].name)).toEqual([
      'mockup-home-20x10-light.png',
      'mockup-settings-20x10-light.png',
    ]);

    pass.block.actions.push({ action: 'passQuestion', run: design, reason: 'Please look at both mockups.' });
    await world.plannerPass();
    const chat = await world.get(BacklogChatService).chat(BACKLOG);
    const shown = chat.messages.find((message) => message.text === 'Please look at both mockups.');
    expect(shown?.attachments?.map((file) => file.name)).toEqual([
      `${design}-plan-1-mockup-home-20x10-light.png`,
      `${design}-plan-1-mockup-settings-20x10-light.png`,
    ]);
    expect((await world.state(design)).reason?.code).toBe('NEEDS_ANSWERS');

    relay.block.actions.push({
      action: 'answerRun',
      run: design,
      answers: [{ body: 'Both look right.' }],
      source: 'person',
      personMessage: await world.say('Both look right.'),
      reason: 'The owner approved both mockups in the chat.',
    });
    await world.plannerPass();
    await world.again(design);

    expect((await world.run(design)).currentStep).toBe('plan-improve');
    for (const [index, file] of MOCKUPS.entries()) {
      expect(readFileSync(join(world.tree(design), file), 'utf8')).toBe(drawings[index].html);
    }
  });
});
