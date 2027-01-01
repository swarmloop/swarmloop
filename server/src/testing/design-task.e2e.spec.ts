import 'reflect-metadata';
import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import { AppConfig } from '../config/env/env';
import { testEnv } from '../config/env/env.spec-helpers';
import { BacklogChatService } from '../api/backlogs/backlog-chat.service';
import { BacklogRepository } from '../history/backlog/backlog.repository';
import { AttachmentStore } from '../history/files/attachment-store';
import { imagesDir } from '../history/files/run-paths';
import { BACKLOG, OWNER, bootPictureFlow, planOf, turnOf } from './picture-flow.spec-helpers';

const KEY = 'm54';

describe('a person asks the backlog planner for pictures of two screens', () => {
  let world: Awaited<ReturnType<typeof bootPictureFlow>>;
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('adds a design task with no code, whose run draws them, and the planner attaches the approved picture to the task that builds the screen', async () => {
    const ask = turnOf('I added a design task for both screens.');
    const pass = turnOf('Passing them on.');
    const relay = turnOf('Passing on the answer.');
    const attach = turnOf('Attaching the approved picture of home.');
    const drawings = [
      { page: 'home', html: '<html><body>Home</body></html>' },
      { page: 'settings', html: '<html><body>Settings</body></html>' },
    ];
    world = await bootPictureFlow(KEY, 'person', {
      plan: [planOf(...drawings), planOf()],
      planner: [ask, pass, relay, attach],
    });
    await world.begin(1);
    ask.block.actions.push({
      action: 'addTasks',
      tasks: [
        {
          id: 'design',
          title: 'Pictures of home and settings',
          description: 'Draw the pictures of the home and settings screens. Write no code.',
          repositories: ['demo'],
          files: ['DESIGN.md'],
          proof: ['the pictures are approved'],
          milestone: 1,
          covers: ['M1.R1'],
          depends: [],
        },
        {
          id: 'home-build',
          title: 'Build the home page',
          description: 'Build the home page.',
          repositories: ['demo'],
          files: ['web/home/page.tsx'],
          proof: ['home.spec.ts'],
          milestone: 1,
          covers: ['M1.R1'],
          depends: ['design'],
        },
      ],
      reason: 'The owner asked for pictures.',
    });

    await world.get(BacklogChatService).post(OWNER, BACKLOG, 'Please draw pictures of home and settings.', 'ask');
    await world.plannerPass();
    const backlog = (await world.get(BacklogRepository).findBacklog(BACKLOG))!;
    const tasks = await world.get(BacklogRepository).tasks(backlog.id as number);
    expect(tasks.find((item) => item.slug === 'design')).toMatchObject({ slug: 'design', files: ['DESIGN.md'] });
    const { design } = await world.runs();

    await world.plan(design, ['home', 'settings']);
    const questions = await world.items(design);
    expect(questions.map((item) => item.parts?.approval)).toEqual(['person']);
    expect(questions[0].parts?.attachments?.map((file) => file.name)).toEqual([
      'drawing-home-20x10-light.png',
      'home-20x10-light.png',
      'drawing-settings-20x10-light.png',
      'settings-20x10-light.png',
    ]);

    pass.block.actions.push({ action: 'passQuestion', run: design, reason: 'Please look at both pictures.' });
    await world.plannerPass();
    const chat = await world.get(BacklogChatService).chat(BACKLOG);
    const shown = chat.messages.find((message) => message.text === 'Please look at both pictures.');
    expect(shown?.attachments?.map((file) => file.name)).toEqual([
      `${design}-plan-1-drawing-home-20x10-light.png`,
      `${design}-plan-baseline-home-20x10-light.png`,
      `${design}-plan-1-drawing-settings-20x10-light.png`,
      `${design}-plan-baseline-settings-20x10-light.png`,
    ]);
    expect((await world.state(design)).reason?.code).toBe('NEEDS_ANSWERS');

    relay.block.actions.push({
      action: 'answerRun',
      run: design,
      answers: [{ body: 'Both look right.' }],
      source: 'person',
      personMessage: await world.say('Both look right.'),
      reason: 'The owner approved both pictures in the chat.',
    });
    await world.plannerPass();
    await world.again(design);

    expect((await world.run(design)).currentStep).toBe('plan-improve');
    attach.block.actions.push({
      action: 'changeTask',
      task: 'home-build',
      revision: 0,
      attachments: [`${design}:drawn-home-20x10-light.png`],
      description: 'Build the home page. Its attached picture is the approved look of home, light.',
    });
    await world.say('Put the approved picture on the home build.');
    await world.plannerPass();
    const attachTurn = world.blocks.prompts.filter((launch) => launch.step === 'backlog-plan').at(-1);
    expect(attachTurn?.prompt).toContain(
      `pictures: ${design}:drawn-home-20x10-light.png (home, light), ${design}:drawn-settings-20x10-light.png (settings, light)`,
    );
    const built = (await world.get(BacklogRepository).tasks(backlog.id as number)).find(
      (task) => task.slug === 'home-build',
    );
    expect(built?.attachments.map((file) => file.name)).toEqual([`${design}-drawn-home-20x10-light.png`]);
    expect(built?.attachments[0].size).toBeGreaterThan(0);
    expect(world.get(AttachmentStore).names(built?.attachmentsOwner as string)).toEqual([
      `${design}-drawn-home-20x10-light.png`,
    ]);
    const runImages = imagesDir(new AppConfig(testEnv({ SWARMLOOP_ROOT: world.flow.app.root })), design);
    for (const { page, html } of drawings) {
      expect(readFileSync(join(runImages, 'plan', '1', `${page}.html`), 'utf8')).toBe(html);
    }
    expect(readdirSync(world.tree(design)).filter((name) => name.endsWith('.html'))).toEqual([]);
  });
});
