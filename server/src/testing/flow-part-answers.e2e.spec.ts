import 'reflect-metadata';
import { RunQueriesService } from '../api/run-queries/run-queries.service';
import { needsPerson } from '../contract/states/state-words';
import { readPlanChat } from '../contract/backlog/plan-chat';
import { NEEDS_ANSWERS } from '../contract/reasons/reason-words';
import { askRecord } from '../steps/shared/questions/answer-record';
import { writeRunState } from '../history/run-state';
import { checkDocker } from './check-docker.spec-helpers';
import { assertInvariants } from './flow-invariants';
import { bootEpicFlow, epicMainKit, KEY, MANIFEST, task } from './flow-epic-main.spec-helpers';
import {
  answerBy,
  DOORS,
  epicInReview,
  partAsks,
  readyParts,
  unanswered,
  ANSWER,
} from './flow-part-answers.spec-helpers';
import type { createFlowHarness } from './flow-harness';
import { storeRun } from './store-run.spec-helpers';
import { BlockAgentRunner, PLAN_CHANGE, type ScriptedAnswer } from './result-answer';

const PLAN = ['add the field - files: src/a2.ts - proof: a2.spec.ts'];
const WIRING = { what: 'the wiring', needed: false, files: ['src/wiring.ts'] };
const EXTRA = { what: 'the extra docs', needed: false, files: ['docs/extra.md'] };
const HAND_BACK = 'hands back: the extra docs';

/** A plan block of a part's plan visit: the plan it gives and the work it leaves out. */
const plan = (outOfScope: unknown[]): ScriptedAnswer => ({
  block: { summary: ['planned the field'], plan: PLAN, covers: [['R1']], change: PLAN_CHANGE, outOfScope },
});

describe('a part is told in the launch what it left out of its plan and what its planner answered', () => {
  let flow: Awaited<ReturnType<typeof createFlowHarness>>;
  let blocks: BlockAgentRunner;
  const docker = checkDocker(() => 0);

  const { runs, documents, childKey, seedEpic, stateOf, handUpQuestion } = epicMainKit(() => flow);

  /** Every launch of a part's plan visit and of the epic's planner takes the `plan` script, in launch order. */
  async function boot(plans: ScriptedAnswer[]): Promise<void> {
    blocks = new BlockAgentRunner({ plan: plans });
    flow = await bootEpicFlow([], docker, MANIFEST, blocks);
    flow.fastWaits();
    await seedEpic([task('a2'), { ...task('c1'), files: ['src/wiring.ts'] }]);
    // The part has no approved plan yet, so its plan step launches its agent.
    const unplanned = JSON.stringify({
      prompt: 'Ship the field\n',
      tickets: [{ key: KEY, summary: 'Ship the field' }],
    });
    const run = (await runs().findRun(part()))!;
    await documents().putDocument(run, 'requirements', `${unplanned}\n`);
    writeRunState(run, { status: 'waiting', currentStep: 'plan' });
    await storeRun(runs(), run);
  }

  const part = () => childKey('a2');
  const planVisit = async () => {
    await flow.app.pipeline.step('plan', part());
    await flow.app.settled();
  };
  const planPrompts = () => blocks.prompts.filter((launch) => launch.step === 'plan').map((launch) => launch.prompt);

  /** The rest of the part is not what this spec is about: it ends there, so no idle part is left for the invariants. */
  async function finish(): Promise<void> {
    const run = (await runs().findRun(part()))!;
    writeRunState(run, { status: 'done', currentStep: 'done' });
    await storeRun(runs(), run);
  }

  /** The part is neither held by a person nor read as one that needs a person. */
  async function expectNoPersonWait(): Promise<void> {
    const { state, reason } = await stateOf(part());
    expect(reason?.code).not.toBe(NEEDS_ANSWERS);
    expect(needsPerson(state, reason)).toBe(false);
  }

  afterEach(async () => {
    jest.restoreAllMocks();
    if (!flow) return;
    await flow.app.settled();
    await assertInvariants(flow.app);
  });

  it("refuses an outOfScope that names a sibling's file in the launch, and the plan goes on without a wait", async () => {
    await boot([plan([WIRING]), plan([])]);

    await planVisit();

    const [first, second] = planPrompts();
    expect(first).not.toContain('leave it out');
    expect(second).toContain("outOfScope: src/wiring.ts is c1's; that work is c1's, leave it out");
    const run = (await runs().findRun(part()))!;
    expect(run.currentStep).not.toBe('plan');
    expect(await documents().latestBody(part(), 'questions')).toBeFalsy();
    const chat = readPlanChat(await documents().latestBody(part(), 'plan_chat')).entries;
    expect(chat.filter((entry) => entry.kind === 'escalation')).toEqual([]);
    await expectNoPersonWait();
    await finish();
  });

  it("keeps the epic planner's answer to a hand-back, and tells the part that answer when it hands the same back again", async () => {
    const answer = 'Finish a2 without the extra docs.';
    await boot([
      plan([EXTRA]),
      {
        block: {
          decision: answer,
          changeTask: [{ id: 'c1', reason: 'it writes the docs', files: ['src/wiring.ts', 'docs/extra.md'] }],
        },
      },
      plan([EXTRA]),
      plan([]),
    ]);

    await planVisit();

    expect((await runs().findRun(part()))!.currentStep).toBe('plan');
    expect((await stateOf(part())).reason?.message).toBe("waiting for the epic's planner");
    await expectNoPersonWait();
    const items = (await flow.app.app.get(RunQueriesService).flow(part())).items;
    expect(items.length).toBeGreaterThan(0);
    expect(items.map((item) => item.holder)).toEqual(items.map(() => 'planner'));

    await handUpQuestion();
    await planVisit();

    const parent = (await runs().findRun(KEY))!;
    const record = await askRecord(documents(), (await runs().findRun(part()))!, parent);
    expect(record).toEqual([expect.objectContaining({ asker: 'subtask:a2', answer: expect.stringContaining(answer) })]);
    const told = planPrompts().find((prompt) => prompt.includes(`${HAND_BACK} was answered: `)) ?? '';
    expect(told).toContain(answer);
    expect(told).toContain('; go on with it and leave it out');
    await expectNoPersonWait();
    expect((await runs().findRun(part()))!.currentStep).not.toBe('plan');
    expect(await documents().latestBody(part(), 'questions')).toBeFalsy();
    await finish();
  });
});

describe("a part's question holds only that part, whatever step its epic is at", () => {
  let flow: Awaited<ReturnType<typeof createFlowHarness>>;
  const docker = checkDocker(() => 0);
  const kit = epicMainKit(() => flow);
  const { runs, documents, childKey, seedEpic, stateOf } = kit;

  afterEach(async () => {
    jest.restoreAllMocks();
    if (!flow) return;
    await flow.app.settled();
  });

  /** The epic comes back to its parts and runs its pass. */
  async function epicPass(): Promise<void> {
    const epic = (await runs().findRun(KEY))!;
    await runs().release(epic, { status: 'waiting' });
    writeRunState(epic, { status: 'waiting', currentStep: 'implement' });
    await storeRun(runs(), epic);
    await flow.app.pipeline.step('implement', KEY);
    await flow.app.settled();
  }

  const partStatus = async (id: string): Promise<string | undefined> => {
    const tasks = JSON.parse((await documents().latestBody(KEY, 'subtasks')) ?? '[]') as {
      id: string;
      status: string;
    }[];
    return tasks.find((item) => item.id === id)?.status;
  };

  it.each(DOORS)(
    'takes the answer once through %s while the epic is in review, and the other parts go on',
    async (door) => {
      flow = await bootEpicFlow([], docker, MANIFEST);
      flow.fastWaits();
      await seedEpic([task('a'), task('b'), task('c')]);
      const line = await partAsks(kit, 'a');
      await readyParts(kit, 'b', 'c');

      // The question is open and the epic's pass goes on: it merges b and starts c.
      await epicPass();
      expect(await unanswered(flow)).toEqual([line]);
      expect([...flow.launched]).toEqual([childKey('c')]);
      expect(await partStatus('b')).toBe('merged');
      expect((await stateOf(KEY)).reason?.code).toBe('SUBTASKS_RUNNING');

      // The epic goes through its own checks into code review, and the question stays on its page.
      await epicInReview(flow, kit);
      expect(await unanswered(flow)).toEqual([line]);

      // The answer is taken while the epic works: the question is gone at once and the epic is not held for it.
      await answerBy(flow, door, line);
      expect(await unanswered(flow)).toEqual([]);
      expect((await stateOf(KEY)).state).toBe('working');

      // The epic comes back to its parts without waiting for an answer, and the part that asked gets it once.
      await epicPass();
      const held = (await stateOf(KEY)).reason?.code;
      expect(held).not.toBe(NEEDS_ANSWERS);
      expect(held).not.toBe('ASKS_PLANNER');
      const record = await askRecord(documents(), (await runs().findRun(KEY))!, null);
      expect(record.filter((item) => item.asker === 'subtask:a' && item.answer.includes(ANSWER))).toHaveLength(1);
      expect([...flow.launched].sort()).toEqual([childKey('a'), childKey('c')]);
      const handed = (await documents().latestBody(childKey('a'), 'answers')) ?? '';
      expect(handed.split(ANSWER)).toHaveLength(2);
    },
  );
});
