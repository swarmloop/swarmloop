import 'reflect-metadata';
import { PlanChatService } from '../api/backlogs/plan-chat.service';
import { parseSubtasks, type Subtask } from '../contract/steps/subtask';
import { REASON } from '../contract/states/run-state';
import { PlanChatStore } from '../history/backlog/plan-chat.store';
import { writeRunState } from '../history/run-state';
import { PlannerTurns } from '../pipeline/planner/turns';
import { StopHolder } from '../pipeline/planner/stops/stop-holder';
import { readContract } from '../steps/shared/planning/contract-items';
import type { checkDocker } from './check-docker.spec-helpers';
import { bootEpicFlow, epicMainKit, KEY, MANIFEST, task } from './flow-epic-main.spec-helpers';
import { readyParts } from './flow-part-answers.spec-helpers';
import type { FlowHarness } from './flow-harness';
import { BlockAgentRunner, type ScriptedAnswer } from './result-answer';
import { storeRun } from './store-run.spec-helpers';

export { KEY };

type Flow = FlowHarness;

/** The five turns of the planner of an epic whose parts have started, each by the door it comes in by. */
export const TURNS = [
  "a part's question",
  'the look after a merge',
  'a message while a step drives',
  'a message while none drives',
  'a held stop',
] as const;
export type Turn = (typeof TURNS)[number];

export const REQUIREMENTS = [
  { id: 'R1', text: 'ship the field' },
  { id: 'R2', text: 'document the field' },
];

/**
 * Part a and part z have started; b waits for z and c waits for a and z, so neither starts while z runs. c covers both
 * requirements, so b may go.
 */
export const parts = (status: Subtask['status'] = 'running'): Subtask[] => [
  { ...task('a'), covers: ['R1'], status },
  { ...task('z'), status: 'running' },
  { ...task('b'), covers: ['R2'], depends: ['z'] },
  { ...task('c'), covers: ['R1', 'R2'], depends: ['a', 'z'] },
];

/** A split task as the planner adds it. */
export const added = (id: string, depends: string[] = []) => ({
  id,
  title: `Task ${id}`,
  description: `Do ${id}.`,
  depends,
  files: [`src/${id}.ts`],
  proof: `${id}.spec.ts`,
  covers: ['R1'],
  change: { type: 'feat', subject: `Do ${id}` },
});

/** What an answer gives, whichever turn it is in. */
export type Actions = Record<string, unknown>;

/** The scripted answer of a turn: a part's question and the look take a decision, the others a reply, and a held stop one act beside it. */
export function answerOf(turn: Turn, actions: Actions, act: Actions = { resume: true }): ScriptedAnswer {
  const decided = { decision: 'the plan changes', ...actions };
  if (turn === "a part's question" || turn === 'the look after a merge') return { block: decided };
  return { block: { reply: 'Done.', ...decided, ...(turn === 'a held stop' ? act : {}) } };
}

/** What the epic is left with, in the words every turn must leave it in. */
export interface Left {
  tasks: { id: string; title: string; depends: string[]; files: string[]; covers: string[] }[];
  decisions: string[];
  items: string[];
}

/** The epic of the scenario with its parts and its scripted planner; every driver goes through the door of its turn. */
export function turnsKit(docker: ReturnType<typeof checkDocker>) {
  let flow!: Flow;
  let blocks!: BlockAgentRunner;
  const kit = epicMainKit(() => flow);
  const { runs, documents, childKey, seedEpic } = kit;

  /** Boots the epic with the planner's answers for `turn`: its own turn is one script, a part's question, a look, a message and a held stop share the other. */
  async function boot(turn: Turn, answers: ScriptedAnswer[], list = parts()): Promise<Flow> {
    // The retry of the own turn after a refusal is a launch of the plan chat, which its script `plan` answers.
    const own = turn === 'a message while none drives';
    blocks = new BlockAgentRunner(
      own ? { 'plan-turn': answers.slice(0, 1), plan: answers.slice(1) } : { plan: answers },
    );
    flow = await bootEpicFlow([], docker, MANIFEST, blocks);
    flow.fastWaits();
    await seedEpic(list);
    // The runs of the parts that have not started wait before their first step, so the pass reads them as parts that wait.
    for (const part of list.filter((item) => ['b', 'c'].includes(item.id))) {
      const run = (await runs().findRun(childKey(part.id)))!;
      writeRunState(run, { status: 'waiting', currentStep: 'requirements' });
      await storeRun(runs(), run);
    }
    const epic = (await runs().findRun(KEY))!;
    await documents().putDocument(epic, 'contract', '- api (owner a): the api\n');
    await documents().putDocument(epic, 'requirement_list', `${JSON.stringify(REQUIREMENTS)}\n`);
    return flow;
  }

  /** The epic comes back to its parts and runs its pass. */
  async function pass(): Promise<void> {
    const epic = (await runs().findRun(KEY))!;
    await runs().release(epic, { status: 'waiting' });
    writeRunState(epic, { status: 'waiting', currentStep: 'implement' });
    await storeRun(runs(), epic);
    await flow.app.pipeline.step('implement', KEY);
    await flow.app.settled();
  }

  /** Part `id` waits in research on a question of its own, which the epic's pass puts to the epic's planner. */
  async function askPlanner(id: string): Promise<void> {
    const part = (await runs().findRun(childKey(id)))!;
    await documents().putDocument(part, 'questions', '- Which type are the ids?\n');
    writeRunState(part, { status: 'waiting', currentStep: 'research' });
    await storeRun(runs(), part);
  }

  /** The part that has started and is stopped on a loop limit: its epic's planner holds it. */
  async function holdPart(id: string): Promise<void> {
    const part = (await runs().findRun(childKey(id)))!;
    writeRunState(part, {
      status: 'waiting',
      currentStep: 'implement',
      reason: { code: REASON.loopLimit, message: 'checks ran 3 times (MAX_RETURNS)' },
    });
    await storeRun(runs(), part);
    await flow.app.app.get(StopHolder).hold(part);
  }

  /** One turn: the door of `turn` is driven once, and the epic's pass that follows takes what it stored. */
  async function drive(turn: Turn, text = 'Change the plan'): Promise<void> {
    if (turn === "a part's question") {
      await askPlanner('a');
      await kit.handUpQuestion();
    } else if (turn === 'the look after a merge') {
      await readyParts(kit, 'a', 'b');
      await kit.handUpQuestion();
      await pass();
    } else if (turn === 'a held stop') {
      await holdPart('a');
      await flow.app.app.get(PlannerTurns).hold(KEY, new Set());
      await flow.app.settled();
      await pass();
    } else if (turn === 'a message while a step drives') {
      await kit.handUpQuestion();
      const chat = flow.app.app.get(PlanChatStore);
      await chat.appendEntry(KEY, {
        key: 'message-1',
        role: 'person',
        author: 'ana',
        text,
        at: new Date(flow.app.clock.now()).toISOString(),
        state: 'pending',
      });
      const run = () => flow.app.pipeline.step('plan', KEY, { auto: true });
      await flow.app.app.get(PlannerTurns).take(KEY, run, new Set());
      await flow.app.settled();
      await pass();
    } else {
      await flow.app.app.get(PlanChatService).send(KEY, text, 'ana');
      await flow.app.settled();
      await pass();
    }
  }

  /** A person's message to the epic, taken in the planner's own turn, and the pass it wakes has ended. */
  async function say(text: string): Promise<void> {
    await flow.app.app.get(PlanChatService).send(KEY, text, 'ana');
    await flow.app.settled();
  }

  const statuses = async () => (await tasks()).map((item) => `${item.id}:${item.status}`);
  const tasks = async () => parseSubtasks(await documents().latestBody(KEY, 'subtasks'));

  /** The plan fields of the tasks and the contract's decisions and items: what must be the same whichever turn gave the change. */
  async function left(): Promise<Left> {
    const contract = readContract((await documents().latestBody(KEY, 'contract')) ?? '');
    return {
      tasks: (await tasks()).map(({ id, title, depends, files, covers }) => ({
        id,
        title,
        depends,
        files,
        covers: covers ?? [],
      })),
      decisions: contract.decisions.map((entry) => entry.text),
      items: contract.items.map((entry) => `${entry.id} (${entry.owner}): ${entry.text}`),
    };
  }

  /** The prompts of the planner's launches, in order: the own turn's retry after a refusal is a launch of the plan chat. */
  const prompts = () =>
    blocks.prompts
      .filter((launch) => launch.step === 'plan-turn' || launch.step === 'plan')
      .map((launch) => launch.prompt);

  return { ...kit, say, statuses, boot, pass, drive, tasks, left, prompts, flow: () => flow, blocks: () => blocks };
}
