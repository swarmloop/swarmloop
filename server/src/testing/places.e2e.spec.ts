import 'reflect-metadata';
import { etaAfter } from '../eta/run-eta';
import { RunEtaStore } from '../history/kept-figures/run-eta.store';
import { PlaceKeeper } from '../pipeline/places/place-keeper';
import { TaskFigures } from '../pipeline/backlog/task-figures';
import { RunCommandsService } from '../api/run-commands/run-commands.service';
import { CommandRepository } from '../history/commands/command.repository';
import { EpicPlaces } from '../steps/shared/epics/epic-places';
import { ContainerGate } from '../sandbox/containers/container-gate';
import { ERROR_CODES } from '../contract/reasons/error-codes';
import { REASON } from '../contract/states/run-state';
import { driveParts, KEY, task } from './flow-epic-main.spec-helpers';
import { BlockAgentRunner, DEFAULT_RESEARCH } from './result-answer';
import { GatedAgents } from './gated-agent.spec-helpers';
import { bootPlaces, placesKit, waitsFor, type PlacesFlow } from './places.spec-helpers';

const PART = 'PROJ-480-p1';
const parts = (count: number) => Array.from({ length: count }, (_, index) => task(`p${index + 1}`));

describe('places: one RUNS_PARALLEL bounds every run on the server', () => {
  let flow: PlacesFlow | undefined;
  const kit = placesKit(() => flow!);

  let agents: GatedAgents | undefined;

  afterEach(async () => {
    // Ends the agents first, so a wait on an open agent can end.
    agents?.endAll();
    agents = undefined;
    jest.restoreAllMocks();
    if (!flow) return;
    await flow.app.settled();
    flow = undefined;
  });

  it('(a) an epic with five ready parts works on four, and the task behind it waits until the epic has no part for a free place', async () => {
    flow = await bootPlaces(4);
    await kit.seedReadyEpic(parts(5));
    await kit.addTask('next', 2);
    const before = flow.launched.length;

    await kit.epicPass();
    await kit.backlogPass();

    expect(kit.launchedSince(before)).toEqual(['PROJ-480-p1', 'PROJ-480-p2', 'PROJ-480-p3', 'PROJ-480-p4']);
    expect(await kit.partNote('p5')).toBe(waitsFor(4));
    expect(await kit.noteOf('next')).toBe(waitsFor(4));
    expect(await kit.runKeyOf('next')).toBeNull();
    expect(await kit.held()).toBe(4);
  });

  it("a milestone's own task runs do not count against its places: two independent tasks that work at once take as long as one", async () => {
    flow = await bootPlaces(4);
    await kit.seedPlainBacklog();
    await kit.addTask('t1', 1);
    await kit.addTask('t2', 2);

    await kit.backlogPass();

    const keeper = flow.app.app.get(PlaceKeeper);
    expect(keeper.held()).toBe(2);
    const runs = await Promise.all(
      ['t1', 't2'].map(async (slug) => (await kit.runs().findRun((await kit.runKeyOf(slug))!))!),
    );
    const store = flow.app.app.get(RunEtaStore);
    for (const run of runs) await store.keep(run, etaAfter(30 * 60_000, flow.app.clock.iso()));
    const milestone = await kit.milestoneId();
    const tasks = runs.map((run, index) => ({
      milestoneId: milestone,
      slug: `t${index + 1}`,
      status: 'running' as const,
      depends: [],
      run,
    }));

    const figures = flow.app.app.get(TaskFigures);
    const both = await figures.timeLeftOf([{ id: milestone }], tasks);
    const one = await figures.timeLeftOf([{ id: milestone }], tasks.slice(0, 1));

    // Two tasks that work at once take as long as one of them; counted one after another they would take longer.
    expect(both.get(milestone)?.leftMs).toBe(one.get(milestone)?.leftMs);
    expect(both.get(milestone)?.leftMs).toBeGreaterThanOrEqual(30 * 60_000);
  });

  it('(b) a part that goes to CI frees its place at once, the red part goes on while the count is full, and the task starts when the count is under the limit', async () => {
    const blocks = new BlockAgentRunner({
      implement: [{ block: { implementation: ['fixed the failed job'], summary: ['fixed'] } }],
    });
    flow = await bootPlaces(4, { blocks });
    await kit.seedReadyEpic(parts(5).slice(1), [task('p1')]);
    await kit.addTask('next', 2);
    await kit.queue(PART);
    const head = await kit.readyForCi('p1');
    flow.host.ci.fail(head, 'FAIL src/p1.spec.ts\n');
    await kit.epicPass();
    await kit.backlogPass();
    expect(await kit.held()).toBe(4);
    expect(await kit.partNote('p5')).toBe(waitsFor(4));
    expect(await kit.noteOf('next')).toBe(waitsFor(4));
    const before = flow.launched.length;

    // The step of the part claims its pipeline: its place is handed on with no tick, and the epic starts part 5 with it.
    await flow.app.pipeline.step('pipeline', PART);
    await flow.app.settled();

    expect(kit.launchedSince(before).filter((key) => key === 'PROJ-480-p5')).toHaveLength(1);
    expect(await kit.held()).toBe(4);
    expect(await kit.noteOf('next')).toBe(waitsFor(4));

    // The part came back red and goes on at once: its implement runs while the count is full.
    expect((await kit.stateOf(PART)).reason?.code).toBe(REASON.returned);
    const resumed = await flow.app.pipeline.step('implement', PART);
    await flow.app.settled();
    expect(resumed.exitCode).toBe(0);
    expect((await kit.stateOf(PART)).reason?.code).not.toBe(REASON.returned);
    expect(await kit.held()).toBe(4);
    await kit.backlogPass();
    expect(await kit.noteOf('next')).toBe(waitsFor(4));
    expect(await kit.runKeyOf('next')).toBeNull();

    // The first change that leaves the count under the limit hands its place to the task.
    await kit.drive('PROJ-480-p2', 'pipeline');
    await flow.app.settled();
    expect(await kit.runKeyOf('next')).not.toBeNull();

    flow.host.ci.pass(head);
    await flow.app.pipeline.step('pipeline', PART);
  });

  it('(c) with one place an epic still starts its first part and finishes', async () => {
    flow = await bootPlaces(1);
    await kit.seedReadyEpic([task('a')]);
    const before = flow.launched.length;

    await kit.epicPass();

    expect(kit.launchedSince(before)).toEqual(['PROJ-480-a']);
    expect(await kit.held()).toBe(1);

    await kit.merged('a');
    await kit.epicPass();

    expect((await kit.partsOf()).map((part) => part.status)).toEqual(['merged']);
    expect((await kit.runs().findRun(KEY))?.currentStep).toBe('checks');
  });

  it('(d) a run started by hand outside a backlog starts at once and takes a place a backlog task waits for', async () => {
    agents = new GatedAgents();
    flow = await bootPlaces(1, { runner: agents });
    agents.through(flow.app.app.get(ContainerGate));
    await kit.seedPlainBacklog();
    await kit.addTask('b', 1);

    await kit
      .commands()
      .submit(
        'start',
        KEY,
        { key: KEY, prompt: 'Ship the field', projects: ['demo'] },
        { create: { targetPath: null } },
      );
    await agents.untilOpen();

    expect(flow.app.pipeline.claimed(KEY)).toBe(true);
    expect(await kit.held()).toBe(1);
    await kit.backlogPass(false);
    expect(await kit.noteOf('b')).toBe(waitsFor(1));
    expect(await kit.runKeyOf('b')).toBeNull();

    const stopping = kit.commands().submit('stop', KEY, {});
    agents.endAll();
    await stopping;
    await flow.app.settled();

    expect(await kit.runKeyOf('b')).not.toBeNull();
  });

  /** The part of an epic that is not the harness key's: its key, from the epic's key and its id. */
  const partKey = (epic: string, id: string) => `${epic}-${id}`;

  /** The start the backlog sent for the task of `key`, accepted and not taken up: the row a stopped server leaves. */
  async function leaveAcceptedStart(key: string): Promise<void> {
    const plan = await flow!.app.app
      .get(RunCommandsService)
      .plan({ key, prompt: 'Do a', projects: ['demo'] }, 'ada', true);
    await flow!.app.app.get(CommandRepository).accept({
      type: 'start',
      key,
      payload: { ...plan },
      idempotencyKey: `places-${key}`,
      admit: () => undefined,
    });
  }

  it('(e) a restart after a start is accepted and before its claim loses no place and gives none twice', async () => {
    agents = new GatedAgents();
    flow = await bootPlaces(1, { runner: agents });
    agents.through(flow.app.app.get(ContainerGate));
    await kit.seedPlainBacklog();
    await kit.addTask('a', 1, KEY);
    await kit.addTask('b', 2);
    await leaveAcceptedStart(KEY);

    // The accepted start counts: the one place is held, and the pass starts nothing.
    expect(await kit.held()).toBe(1);
    await kit.backlogPass(false);
    expect(await kit.noteOf('b')).toBe(waitsFor(1));
    expect(await kit.runKeyOf('b')).toBeNull();
    expect(await kit.startsOf(KEY)).toBe(1);

    await flow.restart();
    await agents.untilOpen();

    // The restart ran the accepted start once: its run claimed its first step and holds the place.
    expect(await kit.startsOf(KEY)).toBe(1);
    expect(await kit.held()).toBe(1);
    await kit.backlogPass(false);
    expect(await kit.startsOf(KEY)).toBe(1);
    expect(await kit.noteOf('b')).toBe(waitsFor(1));
    expect(await kit.runKeyOf('b')).toBeNull();

    const stopping = kit.commands().submit('stop', KEY, {});
    agents.endAll();
    await stopping;
    await flow.app.settled();
    expect(await kit.runKeyOf('b')).not.toBeNull();
  });

  it('(e) after a restart the epic that finds no place joins the line, and the next place is its turn', async () => {
    const other = 'PROJ-481';
    flow = await bootPlaces(1);
    await kit.seedBareEpic(KEY, [task('a1'), task('a2')]);
    await kit.seedBareEpic(other, [task('b1')]);
    const before = flow.launched.length;

    // The startup resumes both epics at the same moment, and whether a resume starts a pass before the flow wires its
    // launcher is open. Each epic's own pass then runs, so that both have offered their parts in either order.
    await flow.restart();
    await flow.app.settled();
    await kit.epicPass(KEY);
    await kit.epicPass(other);

    const startedParts = (offset: number) => [
      ...new Set(kit.launchedSince(offset).filter((key) => key.startsWith(`${KEY}-`) || key.startsWith(`${other}-`))),
    ];
    const [first, ...rest] = startedParts(before);
    expect(rest).toEqual([]);
    const winner = first.startsWith(`${KEY}-`) ? KEY : other;
    const loser = winner === KEY ? other : KEY;
    const loserPart = partKey(loser, loser === KEY ? 'a1' : 'b1');
    const loserParent = (await kit.runs().findRun(loser))!;
    expect(await kit.partNote(loserPart.slice(loser.length + 1), loser)).toBe(waitsFor(1));
    expect(flow.app.app.get(EpicPlaces).standing(loserParent)).toBe(true);

    // The first part goes to CI: its place is kept for the other epic, whose pass (the wake's, or its own when the
    // wake reaches a launcher that only records) takes it and starts its part, and the epic that held the place does
    // not start a second part.
    const mark = flow.launched.length;
    await kit.drive(first, 'pipeline');
    await flow.app.settled();
    await kit.epicPass(loser);

    expect(startedParts(mark)).toEqual([loserPart]);
  });

  it('(f) two epic passes and a backlog pass at the same moment start no more than the free places', async () => {
    flow = await bootPlaces(2);
    const epics = ['PROJ-481', 'PROJ-482'];
    for (const epic of epics) await kit.seedBareEpic(epic, [task('p1'), task('p2'), task('p3')]);
    await kit.seedPlainBacklog();
    await kit.addTask('k', 1);
    const before = flow.launched.length;

    await Promise.all([kit.epicPass(epics[0], false), kit.epicPass(epics[1], false), kit.backlogPass(false)]);
    await flow.app.settled();

    const started = new Set(kit.launchedSince(before));
    expect(started.size).toBe(2);
    expect(await kit.held()).toBe(2);
    for (const epic of epics) {
      for (const id of ['p1', 'p2', 'p3']) {
        if (!started.has(partKey(epic, id))) expect(await kit.partNote(id, epic)).toBe(waitsFor(2));
      }
    }
    if ((await kit.runKeyOf('k')) === null) expect(await kit.noteOf('k')).toBe(waitsFor(2));
  });

  it('(i) with one place a run started by hand whose drive fails after its launch tries are used up frees it, and the waiting task starts with no tick', async () => {
    const gated = new GatedAgents('implement');
    agents = gated;
    flow = await bootPlaces(1, { runner: gated });
    gated.through(flow.app.app.get(ContainerGate));
    // Any other agent can open first, so the case waits for the start of b itself: its key resolves `bStarted` once that
    // start has returned. The harness has already spied the start, so the case wraps the spy's own implementation.
    let startedB!: (key: string) => void;
    const bStarted = new Promise<string>((resolve) => {
      startedB = resolve;
    });
    const spy = jest.spyOn(flow.app.pipeline, 'startDetached');
    const started = spy.getMockImplementation()!;
    spy.mockImplementation(async (name, options, only) => {
      const outcome = await started(name, options, only);
      if (name !== KEY) startedB(name);
      return outcome;
    });
    await kit.seedPlainBacklog();
    await kit.addTask('b', 1);
    await kit
      .commands()
      .submit(
        'start',
        KEY,
        { key: KEY, prompt: 'Ship the field', projects: ['demo'] },
        { create: { targetPath: null } },
      );
    await gated.untilOpen();
    await kit.backlogPass(false);
    expect(await kit.noteOf('b')).toBe(waitsFor(1));

    // Each try dies when the spec ends it; the drive relaunches until its tries are used up, then ends failed. Each
    // launch, relaunch included, is one end, so the bound counts ends, not time.
    for (let turn = 0; turn < 10 && flow.app.pipeline.claimed(KEY); turn++) {
      await gated.untilOpen();
      expect(gated.endOldest()).toBe(true);
      await kit.openOrIdle(gated);
      // A try that died leaves the drive holding its place until it tries again: while the drive holds it, b gets none.
      if (flow.app.pipeline.claimed(KEY)) expect(await kit.runKeyOf('b')).toBeNull();
    }

    expect(flow.app.pipeline.claimed(KEY)).toBe(false);
    expect((await kit.runs().findRun(KEY))?.status).toBe('failed');
    // The drive's end hands the place out and wakes the backlog's pass, which starts the task: no scheduler tick runs here.
    // The case waits for that start first, and only then reads the run key the start stored for b.
    const startedKey = await bStarted;
    expect(await kit.runKeyOf('b')).toBe(startedKey);
  });

  it('(k) with one place a part that waits for its sibling holds no place: the sibling takes the one place and runs', async () => {
    // The first part's research says it needs the second: it waits there, and the one place goes to the second part.
    const blocks = new BlockAgentRunner({
      research: [{ block: { ...DEFAULT_RESEARCH, needs: [{ id: 'p2', what: 'the parser' }] } }],
    });
    flow = await bootPlaces(1, { blocks });
    // Every commit's CI passes: the host reports CI only once something scripts it, and a merge or a default-branch read
    // does that in an order the timing of the parts decides, so the sibling's pipeline would sometimes wait for a run.
    flow.host.ci.runsWhen(() => true);
    driveParts(flow);
    await kit.seedReadyWorktrees([task('p1'), task('p2')]);

    await kit.epicPass();

    expect((await kit.stateOf(kit.childKey('p1'))).reason?.code).toBe(ERROR_CODES.SUBTASK_WAITING);
    // The sibling ran on its own drive, with the one place, to the end of its flow: it holds no place once done.
    expect((await kit.runs().findRun(kit.childKey('p2')))?.codeHost).toBe('gitlab');
    expect((await kit.runs().findRun(kit.childKey('p2')))?.status).toBe('done');
    expect(await kit.held()).toBe(0);
  });
});
