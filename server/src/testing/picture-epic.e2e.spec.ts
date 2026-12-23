import 'reflect-metadata';
import { RunRepository } from '../history/runs/run.repository';
import { bootPictureFlow, planOf, turnOf } from './picture-flow.spec-helpers';

const KEY = 'm54';
const HOME = { html: '<html><body>Home</body></html>' };
const LOOK = 'drawn-home-20x10-light.png';

describe('an epic draws its picture in its own plan, and its part sees it and draws nothing for that page', () => {
  it('one OK of the epic covers its part: the part sees the picture as an approved look and draws no page of it', async () => {
    const pass = turnOf('Passing it on.');
    const relay = turnOf('Passing on the answer.');
    const world = await bootPictureFlow(KEY, 'person', {
      plan: [planOf(HOME), planOf(), planOf(), planOf(HOME), planOf()],
      planner: [pass, relay],
    });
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
  });
});
