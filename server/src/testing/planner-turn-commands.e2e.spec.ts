import 'reflect-metadata';
import { storeRun } from './store-run.spec-helpers';
import { PlanChatStore } from '../history/backlog/plan-chat.store';
import type { PlanChatEntry } from '../contract/backlog/plan-chat';
import { parseSubtasks } from '../contract/steps/subtask';
import { DocumentRepository } from '../history/documents/document.repository';
import { RunRepository } from '../history/runs/run.repository';
import { writeRunState } from '../history/run-state';
import { VisitStartRepository } from '../history/visits/visit-start.repository';
import { StartGate } from '../pipeline/commands/start-gate';
import { PlannerRunPort } from '../pipeline/backlog/planner/run-port';
import { PlannerTurns } from '../pipeline/planner/turns';
import { PlanConversation } from '../steps/shared/planning/plan-conversation';
import { createFlowHarness } from './flow-harness';
import { gapEpic, missing } from './gap-epic.spec-helpers';
import { PLAN_CHANGE, BlockAgentRunner, type ScriptedAnswer } from './result-answer';
import { remember } from './runs.spec-helpers';
import { withPlan } from '../steps/plan/record';
import { writeChat } from '../steps/plan/plan.step.spec-helpers';

const KEY = 'PROJ-481';
const OWNER = 'ana';

const block = (value: unknown): ScriptedAnswer => ({ block: value });
const SPLIT = (id: string) => ({
  id,
  title: `Task ${id}`,
  description: `Do ${id}.`,
  depends: [],
  files: [`src/${id}.ts`],
  proof: `${id}.spec.ts`,
  covers: ['R3'],
  change: { type: 'feat', subject: `Do ${id}` },
});
const contract = [{ id: 'item-1', text: 'd is added', owner: 'a' }];
const SPLIT_R = (id: string, covers: string) => ({ ...SPLIT(id), covers: [covers] });
/** The epic's tasks as they stand when its gap question waits: plan-improve must give the started ones back unchanged. */
const STANDING = [
  SPLIT_R('a', 'R1'),
  SPLIT_R('b', 'R2'),
  SPLIT_R('c', 'R3'),
  {
    id: 'gap-1',
    title: 'Close the gap: Requirement R3',
    description: [
      'The final requirements review marked these as not delivered:',
      '- R3 is missing: nothing writes it',
      'Gap for: R3',
    ].join('\n'),
    depends: ['c'],
    files: ['src/c.ts'],
    proof: 'The requirements review marks R3 met',
    covers: ['R3'],
    change: PLAN_CHANGE,
  },
];
const standing = [
  { id: 'item-1', text: 'the api', owner: 'a' },
  { id: 'item-2', text: 'gap-1 depends on c: both change src/c.ts', owner: 'gap-1' },
  {
    id: 'item-4',
    text: 'subtask gap-1 at 2026-01-01T00:00:00.000Z: The final requirements review marked R3 partial or missing: task gap-1 delivers them.',
    owner: 'gap-1',
  },
  {
    id: 'item-5',
    text: 'subtask gap-1 at 2026-01-01T00:00:01.000Z: The planner decided: Out of scope.',
    owner: 'gap-1',
  },
  ...contract.map((item) => ({ ...item, id: 'item-3' })),
];
const improved = block({
  summary: ['checked'],
  change: PLAN_CHANGE,
  contract: standing,
  tasks: STANDING,
  keep: [],
});
const adds = block({
  reply: 'Added d.',
  decision: 'd closes R3',
  addTask: [SPLIT_R('d', 'R3')],
  contract,
  keep: [],
});

describe('a backlog planner turn sends its commands to a run that waits on a question', () => {
  let flow: Awaited<ReturnType<typeof createFlowHarness>>;
  let blocks: BlockAgentRunner;

  beforeEach(async () => {
    blocks = new BlockAgentRunner({
      plan: [adds],
      'plan-improve': [improved],
    });
    flow = await createFlowHarness(KEY, { blocks, realImplement: 'all', env: { RUNS_PARALLEL: '4' } });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const runs = () => flow.app.app.get(RunRepository);
  const documents = () => flow.app.app.get(DocumentRepository);
  const store = () => flow.app.app.get(PlanChatStore);
  const send = (command: Parameters<PlannerRunPort['send']>[0], key: string) =>
    flow.app.app.get(PlannerRunPort).send(command, OWNER, key);
  const tasks = async () => parseSubtasks(await documents().latestBody(KEY, 'subtasks'));
  const { pass, merged, epic, review } = gapEpic(() => flow, KEY);

  /** An epic that waits on the question of its own gap task that was merged and still left R3 missing. */
  async function waitingEpic(): Promise<string> {
    const parent = await epic();
    parent.epicAt = flow.app.clock.iso();
    await storeRun(runs(), parent);
    await review(parent, missing('nothing writes it'));
    await pass();
    await merged('gap-1', 4);
    await pass();
    await pass();
    await review(parent, missing('still not written'));
    await pass();
    const asked = (await documents().latestBody(KEY, 'subtask_questions')) ?? '';
    expect(asked).toContain('R3 is still missing after gap task gap-1 merged');
    await writeChat(flow.app.app, flow.app.root, KEY, 'claude');
    // The passes above ran the step by hand: the epic waits where its own question was asked.
    const waiting = (await runs().findRun(KEY))!;
    writeRunState(waiting, { status: 'waiting', currentStep: 'implement' });
    await storeRun(runs(), waiting);
    return asked;
  }

  it('lands the answer and then takes the message as part actions, and the added task starts', async () => {
    await waitingEpic();
    flow.app.clock.advance(1000);

    let release!: () => void;
    const stored = new Promise<void>((resolve) => (release = resolve));
    // The epic's first hop waits until the message is routed, so the message reaches it before that hop is decided.
    const admit = Reflect.get<StartGate, 'admit'>(StartGate.prototype, 'admit');
    jest.spyOn(StartGate.prototype, 'admit').mockImplementationOnce(async function (this: StartGate, ...args) {
      await stored;
      return admit.apply(this, args);
    });
    await send({ type: 'answer', run: KEY, answers: [{ body: 'Out of scope.' }], source: 'planner' }, 'turn-0');
    await send({ type: 'planChat', run: KEY, message: 'Also add d' }, 'turn-1');
    release();
    await flow.app.settled();
    await flow.settle();
    await flow.app.settled();

    expect(await documents().latestBody(KEY, 'answers')).toContain('answer: The planner decided: Out of scope.');
    // The answer started the epic, and its planner took the message before the epic's next step: plan, then plan-improve, then task d.
    expect(blocks.steps.slice(0, 2)).toEqual(['plan', 'plan-improve']);
    expect(blocks.prompts.filter((launch) => launch.step === 'plan').at(-1)?.prompt).toContain('Also add d');
    expect(await store().pending(KEY)).toEqual([]);
    expect((await tasks()).map((item) => item.id)).toEqual(['a', 'b', 'c', 'gap-1', 'd']);
    expect(await runs().findRun(`${KEY}-d`)).not.toBeNull();
  });

  it('stores a message alone as a pending message for the planner, and the answers do not hold it', async () => {
    await waitingEpic();
    flow.app.clock.advance(1000);

    await send({ type: 'planChat', run: KEY, message: 'Also add d' }, 'turn-2');

    expect((await store().read(KEY)).entries).toEqual([
      expect.objectContaining({ text: 'Also add d', state: 'pending' }),
    ]);
    expect(await documents().latestBody(KEY, 'answers')).toBeFalsy();
  });
});

describe('an answer and a message to a run that waits at implement with an escalated question', () => {
  let flow: Awaited<ReturnType<typeof createFlowHarness>>;

  beforeEach(async () => {
    const blocks = new BlockAgentRunner({
      'plan-turn': [block({ reply: 'Noted.' })],
      plan: [block({ reply: 'Use the cursor.' })],
    });
    flow = await createFlowHarness(KEY, { blocks, realImplement: 'all', env: { RUNS_PARALLEL: '4' } });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('lets the planner read the answer while its message turn runs, then starts implement and takes the message', async () => {
    const runs = flow.app.app.get(RunRepository);
    const documents = flow.app.app.get(DocumentRepository);
    const store = flow.app.app.get(PlanChatStore);
    const run = await remember(runs, documents, KEY, 'implement', 'waiting');
    await writeChat(flow.app.app, flow.app.root, KEY, 'claude');
    const requirements = (await documents.latestBody(KEY, 'requirements')) ?? '';
    await documents.putDocument(
      run,
      'requirements',
      withPlan(requirements, { name: '', overview: '', items: ['Use the cursor'], decision: 'approve' }),
    );
    const escalation: PlanChatEntry = {
      key: 'escalate-ask-1',
      role: 'planner',
      kind: 'escalation',
      from: 'implement',
      text: 'Which pagination do you want?',
      at: flow.app.clock.iso(),
      state: 'pending',
    };
    // The planner escalates the question to the person, as its own turn does: the run waits for the answer.
    await store.appendEntry(KEY, escalation);
    await flow.app.app.get(PlannerTurns).escalate(run, escalation);

    // The message turn of the planner waits until the test releases it, so the answer reaches the run while it runs.
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    const visit = Reflect.get<PlanConversation, 'visit'>(PlanConversation.prototype, 'visit');
    jest.spyOn(PlanConversation.prototype, 'visit').mockImplementationOnce(async function (
      this: PlanConversation,
      ...args
    ) {
      await released;
      return visit.apply(this, args);
    });
    let reached!: () => void;
    const settleReached = new Promise<void>((resolve) => (reached = resolve));
    const settle = Reflect.get<PlannerTurns, 'settle'>(PlannerTurns.prototype, 'settle');
    jest.spyOn(PlannerTurns.prototype, 'settle').mockImplementation(function (this: PlannerTurns, ...args) {
      reached();
      return settle.apply(this, args);
    });

    flow.app.clock.advance(1000);
    await flow.app.app
      .get(PlannerRunPort)
      .send({ type: 'planChat', run: KEY, message: 'Going on, please.' }, OWNER, 'turn-message');
    await flow.app.app
      .get(PlannerRunPort)
      .send(
        { type: 'answer', run: KEY, answers: [{ body: 'Use the cursor.' }], source: 'planner' },
        OWNER,
        'turn-answer',
      );
    await settleReached;
    release();
    await flow.app.settled();
    await flow.settle();
    await flow.app.settled();

    const { entries } = await store.read(KEY);
    expect(entries.find((entry) => entry.key === escalation.key)?.state).toBe('taken');
    expect(await store.pending(KEY)).toEqual([]);
    expect(entries.some((entry) => entry.text.includes('was refused'))).toBe(false);
    const started = await flow.app.app.get(VisitStartRepository).forRun(run.id);
    expect(started.map((row) => row.step)).toContain('implement');
  });
});
