import 'reflect-metadata';
import { mkdirSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { DocumentRepository } from '../history/documents/document.repository';
import { RunRepository } from '../history/runs/run.repository';
import { planFields, withPlan } from '../steps/plan/record';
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
});
