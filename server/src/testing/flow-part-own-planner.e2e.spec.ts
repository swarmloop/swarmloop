import 'reflect-metadata';
import { REASON } from '../contract/states/run-state';
import { readPlanChat } from '../contract/backlog/plan-chat';
import { PlanChatStore } from '../history/backlog/plan-chat.store';
import { RunRepository } from '../history/runs/run.repository';
import { QuestionHolds } from '../steps/shared/questions/question-holds';
import { checkDocker } from './check-docker.spec-helpers';
import { assertInvariants } from './flow-invariants';
import { bootEpicFlow, driveParts, epicMainKit, MANIFEST, task } from './flow-epic-main.spec-helpers';
import { answerBy, unanswered } from './flow-part-answers.spec-helpers';
import { ANSWER, PASSED, QUESTION, ownPlannerRunner, seedPartPlanChat } from './flow-part-own-planner.spec-helpers';
import type { createFlowHarness } from './flow-harness';
import type { BlockAgentRunner, ScriptedAnswer } from './result-answer';

const EARLIER = 'Keep the ids short.';
const EARLIER_AT = '2000-01-01T00:00:00.000Z';

describe('a part that asks its own planner goes on by itself once it is answered', () => {
  let flow: Awaited<ReturnType<typeof createFlowHarness>>;
  let blocks: BlockAgentRunner;
  const sent: { type: string; key: string }[] = [];
  const docker = checkDocker(() => 0);

  const { documents, childKey, seedEpic, stateOf, handUpQuestion } = epicMainKit(() => flow);
  const part = () => childKey('c2');

  afterEach(async () => {
    jest.restoreAllMocks();
    if (!flow) return;
    await flow.app.settled();
    await assertInvariants(flow.app);
  });

  /**
   * The epic with its one part, which has planned. The part's first visit asks QUESTION; a person starts that visit as
   * setup, and every start after it is the machine's or the epic's.
   */
  async function boot(plan: ScriptedAnswer[]): Promise<void> {
    blocks = ownPlannerRunner(plan);
    flow = await bootEpicFlow(sent, docker, MANIFEST, blocks, true, ['implement']);
    driveParts(flow);
    flow.fastWaits();
    await seedEpic([{ ...task('c2'), status: 'running' }]);
    await seedPartPlanChat(flow, part());
    await flow.app.pipeline.step('implement', part());
    await flow.app.settled();
  }

  const chatOf = async () => readPlanChat(await documents().latestBody(part(), 'plan_chat')).entries;
  const questionsOf = async () => (await chatOf()).filter((entry) => entry.kind === 'question');
  const implementPrompts = () =>
    blocks.prompts.filter((launch) => launch.step === 'implement').map((launch) => launch.prompt);
  /** The planner's launches that take the part's question. */
  const questionTurns = () =>
    blocks.prompts.filter(
      (launch) => (launch.step === 'plan-turn' || launch.step === 'plan') && launch.prompt.includes(QUESTION),
    );

  /** A machine's start of the part: one reconciler pass, which wakes a part that waits on its question. */
  async function machineStart(): Promise<void> {
    await flow.reconcile();
    await flow.app.settled();
  }

  it('lets the own planner answer the question, and the step goes on with the answer, asking once', async () => {
    await boot([{ block: { reply: ANSWER } }]);
    await machineStart();

    expect(await questionsOf()).toHaveLength(1);
    expect((await chatOf()).filter((entry) => entry.state === 'pending')).toEqual([]);
    expect(questionTurns()).toHaveLength(1);
    expect(implementPrompts()).toHaveLength(2);
    expect(implementPrompts()[1]).toContain(ANSWER);
  });

  it('lets the own planner pass the question on, and starts the step once the epic answers it', async () => {
    await boot([{ block: { reply: 'The epic decides.', escalate: PASSED } }]);
    await machineStart();
    await handUpQuestion();
    expect(await unanswered(flow)).toHaveLength(1);

    const [line] = await unanswered(flow);
    await answerBy(flow, 'the answers API', line);

    expect(await questionsOf()).toHaveLength(1);
    expect(implementPrompts()).toHaveLength(2);
    expect(implementPrompts()[1]).toContain(ANSWER);
    expect(await unanswered(flow)).toEqual([]);
  });

  it('starts the step once when two answers wait for it, with both in the prompt, oldest first', async () => {
    await boot([{ block: { reply: 'The epic decides.', escalate: PASSED } }]);
    await flow.app.app.get(PlanChatStore).appendEntry(part(), {
      key: 'answer-ask-implement-attempt-0',
      role: 'planner',
      kind: 'answer',
      from: 'implement',
      text: EARLIER,
      at: EARLIER_AT,
      state: 'pending',
    });
    await machineStart();
    await handUpQuestion();
    const [line] = await unanswered(flow);
    await answerBy(flow, 'the answers API', line);

    expect(implementPrompts()).toHaveLength(2);
    const prompt = implementPrompts()[1];
    expect(prompt.indexOf(EARLIER)).toBeGreaterThan(-1);
    expect(prompt.indexOf(EARLIER)).toBeLessThan(prompt.indexOf(ANSWER));
    expect(prompt).toContain('the later one holds');
    expect((await chatOf()).filter((entry) => entry.kind === 'answer' && entry.state === 'pending')).toEqual([]);
  });

  it("runs no agent on a machine's start while the epic's planner holds the passed-on question, and puts no second question", async () => {
    await boot([{ block: { reply: 'The epic decides.', escalate: PASSED } }]);
    await machineStart();
    await handUpQuestion();
    const before = blocks.prompts.length;

    await machineStart();
    await flow.app.pipeline.startDetached(part(), { startBy: 'machine' });
    await flow.app.settled();

    expect(blocks.prompts.length).toBe(before);
    expect(await questionsOf()).toHaveLength(1);
    const run = (await flow.app.app.get(RunRepository).findRun(part()))!;
    const { reason } = await stateOf(part());
    expect(reason?.code).toBe(REASON.asksPlanner);
    expect(await flow.app.app.get(QuestionHolds).facts(run)).toMatchObject({ needsAnswers: false, epicPlanner: true });
  });
});
