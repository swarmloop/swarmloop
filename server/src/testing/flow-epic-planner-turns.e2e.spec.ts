import 'reflect-metadata';
import { REASON, STOP_NOTE } from '../contract/states/run-state';
import { storedState, writeRunState } from '../history/run-state';
import { RunQueriesService } from '../api/run-queries/run-queries.service';
import { RunListRows } from '../api/run-queries/run-list/rows';
import { OverviewService } from '../api/overview/overview.service';
import { BacklogQueries } from '../pipeline/backlog/queries';
import { ARTIFACTS } from '../steps/contract/artifacts';
import { InputReader } from '../steps/contract/input-reader';
import { StarterBriefing } from '../steps/shared/starters/starter-briefing';
import { checkDocker } from './check-docker.spec-helpers';
import {
  added,
  answerOf,
  KEY,
  parts,
  turnsKit,
  TURNS,
  type Actions,
  type Left,
  type Turn,
} from './flow-epic-planner-turns.spec-helpers';
import { storeRun } from './store-run.spec-helpers';

const docker = checkDocker(() => 0);

const REASON_TEXT = 'it follows from the message';
const DECISION = 'the plan changes';

/** The task as the planner's plan lists it. */
const planned = (id: string, depends: string[], covers: string[]): Left['tasks'][number] => ({
  id,
  title: `Task ${id}`,
  depends,
  files: [`src/${id}.ts`],
  covers,
});
const A = planned('a', [], ['R1']);
const Z = planned('z', [], []);
const B = planned('b', ['z'], ['R2']);
const C = planned('c', ['a', 'z'], ['R1', 'R2']);
const API = 'api (a): the api';

describe('every turn of the planner of an epic with started parts', () => {
  const kit = turnsKit(docker);
  afterEach(async () => {
    jest.restoreAllMocks();
    await kit.flow()?.app.settled();
  });

  /** The look turn seeds part a merged: it is the part the look is about, and the others are as in every turn. */
  const list = (turn: Turn) => parts(turn === 'the look after a merge' ? 'waiting' : 'running');

  const changes: [string, Actions, Left][] = [
    [
      'adds a task',
      { addTask: [added('d', ['b'])] },
      { tasks: [A, Z, B, C, planned('d', ['b'], ['R1'])], decisions: [DECISION], items: [API] },
    ],
    [
      'changes a part that has not started: takes a dependency off',
      { changeTask: [{ id: 'c', reason: REASON_TEXT, depends: ['z'] }] },
      { tasks: [A, Z, B, { ...C, depends: ['z'] }], decisions: [DECISION], items: [API] },
    ],
    [
      'drops a part that has not started',
      { dropTask: [{ id: 'b', reason: REASON_TEXT }] },
      { tasks: [A, Z, C], decisions: [DECISION], items: [API] },
    ],
    [
      'adds a task with its contract entry',
      { addTask: [added('d')], contract: [{ id: 'item-d', text: 'd is stored', owner: 'd' }] },
      {
        tasks: [A, Z, B, C, planned('d', [], ['R1'])],
        decisions: [DECISION],
        items: [API, 'item-d (d): d is stored'],
      },
    ],
    ['decides alone', {}, { tasks: [A, Z, B, C], decisions: [DECISION], items: [API] }],
  ];

  describe.each(changes)('%s', (_name, actions, expected) => {
    it.each(TURNS)('in %s', async (turn) => {
      await kit.boot(turn, [answerOf(turn, actions)], list(turn));

      await kit.drive(turn);

      expect(await kit.left()).toEqual(expected);
    });
  });

  const unchanged: Left = { tasks: [A, Z, B, C], decisions: [], items: [API] };
  const refusals: [string, Actions, string][] = [
    [
      'a change of a started part',
      { changeTask: [{ id: 'a', reason: REASON_TEXT, title: 'Another title' }] },
      'a has started: changeTask may only add files to it, and dropTask is only for tasks that have not started',
    ],
    [
      'a drop of a started part',
      { dropTask: [{ id: 'a', reason: REASON_TEXT }] },
      'a has started: changeTask may only add files to it, and dropTask is only for tasks that have not started',
    ],
    [
      'a cycle',
      {
        changeTask: [
          { id: 'b', reason: REASON_TEXT, depends: ['c'] },
          { id: 'c', reason: REASON_TEXT, depends: ['b'] },
        ],
      },
      'tasks have a dependency cycle: b -> c -> b',
    ],
    [
      'an unknown id',
      { changeTask: [{ id: 'zz', reason: REASON_TEXT, title: 'x' }] },
      'changeTask: no task has the id zz',
    ],
    ['a requirement left uncovered', { requirements: ['log every change'] }, 'R3 is not covered: log every change'],
  ];

  describe.each(refusals)('refuses %s', (_name, actions, words) => {
    it.each(TURNS)('in %s, and the planner is asked again in the same visit', async (turn) => {
      await kit.boot(turn, [answerOf(turn, actions), answerOf(turn, {})], list(turn));

      await kit.drive(turn);

      const asked = kit.prompts();
      expect(asked).toHaveLength(2);
      expect(asked[1]).toContain(`The server refused:\n- ${words}`);
      const left = await kit.left();
      expect(left.tasks).toEqual(unchanged.tasks);
      expect(left.items).toEqual(unchanged.items);
      expect(left.decisions.every((text) => text === DECISION)).toBe(true);
    });
  });

  const OWN = 'a message while none drives' as const;
  const planVisits = () => kit.prompts().length;

  it('takes a dependency off a part that has not started in one visit, and the part starts in the pass that follows', async () => {
    const take = { changeTask: [{ id: 'c', reason: REASON_TEXT, depends: [] }] };
    await kit.boot(OWN, [answerOf(OWN, take)]);
    expect([...kit.flow().launched]).toEqual([]);

    await kit.say('c needs neither a nor z');

    expect(planVisits()).toBe(1);
    expect((await kit.tasks()).find((task) => task.id === 'c')?.depends).toEqual([]);
    expect([...kit.flow().launched]).toEqual([kit.childKey('c')]);
    expect(await kit.statuses()).toEqual(['a:running', 'z:running', 'b:waiting', 'c:running']);
  });

  it('reaches the contract in the visit of a message that sets a rule, and the next review and the siblings read it', async () => {
    const rule = 'Ids are numbers.';
    const sets = { decision: rule, changeTask: [{ id: 'b', reason: REASON_TEXT, description: rule }] };
    await kit.boot(OWN, [answerOf(OWN, sets)]);

    await kit.say('Ids are numbers everywhere');

    expect(planVisits()).toBe(1);
    expect((await kit.left()).decisions).toEqual([rule]);
    const reviewed = await new InputReader(kit.documents()).reread(KEY, ARTIFACTS.contract);
    expect(reviewed).toContain(rule);
    const sibling = (await kit.runs().findRun(kit.childKey('c')))!;
    const told = await new StarterBriefing(kit.runs(), kit.documents()).prepare(sibling, 'implement', null, {
      continued: false,
    });
    expect(told?.told).toContain(rule);
  });

  it('answers a held stop by skipping the part, adding its replacement and pointing the waiting part at it, in one answer', async () => {
    const turn = 'a held stop' as const;
    const replace = {
      addTask: [added('a2')],
      changeTask: [{ id: 'c', reason: REASON_TEXT, depends: ['a2', 'z'] }],
    };
    await kit.boot(turn, [answerOf(turn, replace, { skip: 'a' })]);

    await kit.drive(turn);

    expect(kit.prompts()).toHaveLength(1);
    expect(await kit.statuses()).toEqual(['a:skipped', 'z:running', 'b:waiting', 'c:waiting', 'a2:running']);
    expect((await kit.left()).tasks.find((task) => task.id === 'c')?.depends).toEqual(['a2', 'z']);
  });

  it('changes the plan of a stopped epic and starts nothing, then takes the change at the Resume', async () => {
    const adds = { addTask: [added('d', ['b'])] };
    await kit.boot(OWN, [answerOf(OWN, adds)]);
    const epic = (await kit.runs().findRun(KEY))!;
    writeRunState(epic, {
      status: 'stopped',
      currentStep: 'implement',
      reason: { code: REASON.stopped, message: STOP_NOTE },
    });
    await storeRun(kit.runs(), epic);

    await kit.say('Also add d');

    expect(planVisits()).toBe(1);
    expect([...kit.flow().launched]).toEqual([]);
    expect((await kit.left()).tasks.map((task) => task.id)).toEqual(['a', 'z', 'b', 'c']);
    expect((await kit.runs().findRun(KEY))?.status).toBe('stopped');

    await kit.flow().person('resume');

    expect((await kit.left()).tasks.map((task) => task.id)).toEqual(['a', 'z', 'b', 'c', 'd']);
  });

  it('skips a part the planner drops in a message, and the run list, the Backlogs page and the Overview count three parts', async () => {
    await kit.boot(OWN, [answerOf(OWN, { dropTask: [{ id: 'b', reason: REASON_TEXT }] })]);

    await kit.say('Drop b, it is not needed');

    const app = kit.flow().app.app;
    const { outcome, reason } = storedState((await kit.runs().findRun(kit.childKey('b')))!);
    expect([outcome, reason?.message]).toEqual(['skipped', `skipped by its epic: ${REASON_TEXT}`]);
    const total = (counts: Partial<Record<string, number>>) =>
      Object.values(counts).reduce<number>((sum, n) => sum + (n ?? 0), 0);
    const listed = (await app.get(RunQueriesService).list()).runs.find((run) => run.key === KEY)?.taskCounts ?? {};
    expect(listed).not.toHaveProperty('skipped');
    expect(total(listed)).toBe(3);
    const backlog = await app.get(BacklogQueries).view('shop', 'all');
    expect(backlog.tasks.find((task) => task.runKey === KEY)?.subtaskCounts?.total).toBe(3);
    const { view } = await app.get(RunListRows).read();
    const overview = await app.get(OverviewService).answer(view, 'all', 0);
    const working = overview.scopes.flatMap((scope) => scope.working.runs).find((run) => run.key === KEY);
    expect(working?.subtasks?.total).toBe(3);
  });
});
