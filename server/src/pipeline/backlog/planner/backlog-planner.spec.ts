import { storeRun } from '../../../testing/store-run.spec-helpers';
import type { BacklogTurnAction } from '../../../agent-result/definitions/backlog-turn';
import { backgroundWork } from '../../../core/runtime/background-work';
import { HostUnavailable } from '../../../core/errors/swarmloop-error';
import { NoFailedTurn } from './backlog-planner';
import { writeRunState } from '../../../history/run-state';
import { DocumentRepository } from '../../../history/documents/document.repository';
import { ARTIFACTS } from '../../../steps/contract/artifacts';
import { plannerTurnsHarness } from './planner-turns.spec-helpers';
import { turnResult } from './planner-scenarios.spec-helpers';

type Harness = Awaited<ReturnType<typeof plannerTurnsHarness>>;

async function withTurns(body: (harness: Harness) => Promise<void>, env: Record<string, string> = {}): Promise<void> {
  const harness = await plannerTurnsHarness(env);
  try {
    await body(harness);
  } finally {
    jest.useRealTimers();
    await harness.close();
  }
}

/** A backlog of the owner `ada` over the repository web, with a green main. */
async function backlogOf(h: Harness): Promise<number> {
  h.setMain('web');
  return (await h.seedBacklog('one')).id as number;
}

const addTask = (id: string, extra: object = {}): BacklogTurnAction => ({
  action: 'addTasks',
  tasks: [{ id, title: id, description: `Do ${id}`, repositories: ['web'], files: [`${id}.ts`], ...extra }],
});

async function launched(h: Harness, count: number): Promise<void> {
  for (let turn = 0; turn < 100_000 && h.agent.launches.length < count; turn += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  expect(h.agent.launches.length).toBeGreaterThanOrEqual(count);
}

/** Yields to the event loop until `count` running statuses of the turn are shown, bounded as `launched` is; the caller asserts. */
async function untilRunningShown(h: Harness, count: number): Promise<void> {
  for (let turn = 0; turn < 100_000; turn += 1) {
    if (h.shown.filter((entry) => entry.turn?.status === 'running').length >= count) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
}

describe('BacklogPlanner', () => {
  it('answers a message with a proposed milestone, starts nothing before the owner runs it, and starts its tasks after', () =>
    withTurns(async (h) => {
      const id = await backlogOf(h);
      h.agent.script = [
        turnResult(
          'I propose M1: search. Run it?',
          { action: 'proposeMilestone', title: 'Search', goal: 'Find things' },
          addTask('search', { milestone: 1 }),
        ),
      ];
      await h.say(id, 'plan search for me');
      await backgroundWork.settled();

      expect(await h.lines(id)).toEqual(['person: plan search for me', 'planner: I propose M1: search. Run it?']);
      expect((await h.chat.lastMessages(id, 10)).messages.map((message) => message.proposes)).toEqual([null, 1]);
      await h.tick();
      await backgroundWork.settled();
      expect(h.started()).toEqual([]);
      expect(h.agent.launches).toHaveLength(1);

      await h.actions.runMilestone('ada', 'one', 1);
      await h.tick();
      expect(h.started()).toEqual(['search']);
      expect(h.shown.some((entry) => entry.message?.proposes === 1)).toBe(true);
      // The live message carries the names of the tasks of the milestone it proposes, so the chat lists them with no other read.
      expect(h.shown.find((entry) => entry.message?.proposes === 1)?.names).toMatchObject([
        { slug: 'search', milestone: 1 },
      ]);
      expect(h.shown.at(-1)?.turn).toMatchObject({ status: 'done' });
    }));

  it('stores the milestone that is active when a turn starts, and none while no milestone is active', () =>
    withTurns(async (h) => {
      const id = await backlogOf(h);
      h.agent.script = [turnResult('First.'), turnResult('Second.')];
      await h.seedMilestone(id, 1, 'proposed');
      await h.say(id, 'before');
      await backgroundWork.settled();
      const active = await h.seedMilestone(id, 2);
      await h.say(id, 'after');
      await backgroundWork.settled();

      expect((await h.turnsOf(id)).map((turn) => turn.milestoneId)).toEqual([null, active.id]);
    }));

  it("tells the hub the milestone of a turn that cost money, so the page and the list show the turn's cost", () =>
    withTurns(async (h) => {
      const id = await backlogOf(h);
      h.agent.script = [turnResult('Done.')];
      const active = await h.seedMilestone(id, 2);
      await h.say(id, 'plan it');
      await backgroundWork.settled();

      const [turn] = await h.turnsOf(id);
      expect(turn.usd).toBeGreaterThan(0);
      expect(h.changed).toContainEqual(expect.objectContaining({ backlog: 'one', milestones: [active.number] }));
    }));

  it('launches nothing and reads no host for a backlog with no message and no event', () =>
    withTurns(async (h) => {
      await h.seedBacklog('one');
      await h.tick();
      await backgroundWork.settled();
      expect(h.agent.launches).toEqual([]);
      expect(h.workspace.opened).toEqual([]);
    }));

  it('takes a message and an event that come while a turn runs into that turn, and gets one follow-up before its answer is applied', () =>
    withTurns(async (h) => {
      const id = await backlogOf(h);
      h.agent.script = [turnResult('First answer.'), turnResult('Second answer, with both.')];
      let release = (): void => undefined;
      h.agent.gate = new Promise<void>((resolve) => (release = resolve));
      await h.say(id, 'first');
      await launched(h, 1);
      await h.say(id, 'second');
      await h.backlogs.recordEvent(id, 'main-red:web:abc', 'main-red', { repository: 'web', head: 'abc' });
      h.planner.wake(id);
      h.agent.gate = null;
      release();
      await backgroundWork.settled();

      const [only] = await h.turnsOf(id);
      expect(await h.turnsOf(id)).toHaveLength(1);
      expect(only.status).toBe('done');
      expect(h.agent.launches).toHaveLength(2);
      expect(h.agent.launches[1].prompt).toContain('second');
      expect(h.agent.launches[1].prompt).toContain('main red');
      const takenByNew = await h.chat.itemsOfTurn(only.turnKey);
      expect(takenByNew.messages.map((message) => message.text)).toEqual(['first', 'second']);
      expect(takenByNew.events.map((event) => event.kind)).toEqual(['main-red']);
      expect(await h.lines(id)).toEqual(['person: first', 'person: second', 'planner: Second answer, with both.']);
    }));

  it('stops the planner of a backlog marked for deletion: the turn under way is stopped and applies nothing, and no turn starts for it after a wake or a restart', () =>
    withTurns(async (h) => {
      const id = await backlogOf(h);
      h.agent.script = [turnResult('First answer.', addTask('a')), turnResult('Never sent.')];
      let release = (): void => undefined;
      h.agent.gate = new Promise<void>((resolve) => (release = resolve));
      // The sandbox's stop of the turn ends its held launch, as a real stop does.
      h.stops.onStop = () => release();
      await h.say(id, 'first');
      await launched(h, 1);
      const [turn] = await h.turnsOf(id);
      await h.deletes.mark('ada', 'one');
      await backgroundWork.settled();

      expect(h.stops.keys).toEqual([[turn.turnKey, 'backlog-plan']]);
      expect(h.runStop.halted(turn.turnKey)).toBe(true);
      h.planner.wake(id);
      await backgroundWork.settled();
      await h.restart();
      await backgroundWork.settled();

      expect(h.agent.launches).toHaveLength(1);
      expect(await h.backlogs.tasks(id)).toEqual([]);
    }));

  it('starts a next turn for a message that comes after the follow-up was sent', () =>
    withTurns(async (h) => {
      const id = await backlogOf(h);
      h.agent.script = [turnResult('One.'), turnResult('Two.'), turnResult('Three.')];
      h.agent.started = async () => {
        // The first launch gets a message while it works; the follow-up gets one after it is sent.
        const launch = h.agent.launches.length;
        if (launch <= 2) await h.say(id, launch === 1 ? 'during' : 'late');
      };
      await h.say(id, 'first');
      await backgroundWork.settled();

      expect((await h.turnsOf(id)).map((turn) => turn.status)).toEqual(['done', 'done']);
      expect(h.agent.launches).toHaveLength(3);
      expect(h.agent.launches[1].prompt).toContain('during');
      expect(await h.lines(id)).toEqual([
        'person: first',
        'person: during',
        'person: late',
        'planner: Two.',
        'planner: Three.',
      ]);
    }));

  it('keeps what a turn took while it ran when the turn fails, and runs it with that on Resume', () =>
    withTurns(async (h) => {
      const id = await backlogOf(h);
      let release = (): void => undefined;
      h.agent.gate = new Promise<void>((resolve) => (release = resolve));
      h.agent.script = ['crash', turnResult('Back.')];
      await h.say(id, 'first');
      await launched(h, 1);
      await h.say(id, 'during');
      h.agent.gate = null;
      release();
      await backgroundWork.settled();

      const [failed] = await h.turnsOf(id);
      expect(failed.status).toBe('failed');
      expect((await h.chat.itemsOfTurn(failed.turnKey)).messages.map((message) => message.text)).toEqual([
        'first',
        'during',
      ]);
      await h.planner.resume('one');
      await backgroundWork.settled();
      expect(h.agent.launches[1].freshPrompt).toContain('plan one in');
      expect((await h.turnsOf(id)).map((turn) => turn.status)).toEqual(['done']);
    }));

  it('shows the status of the turn again after it took an item', () =>
    withTurns(async (h) => {
      const id = await backlogOf(h);
      let release = (): void => undefined;
      h.agent.gate = new Promise<void>((resolve) => (release = resolve));
      await h.say(id, 'first');
      await launched(h, 1);
      const before = h.shown.filter((entry) => entry.turn?.status === 'running').length;
      await h.say(id, 'second');
      // The gate holds the turn until released below, so this waits for the take's status, not the turn.
      await untilRunningShown(h, before + 1);
      try {
        expect(h.shown.filter((entry) => entry.turn?.status === 'running').length).toBe(before + 1);
      } finally {
        // Released even when the assertion fails, so the harness can close the turn and report the failure.
        h.agent.gate = null;
        release();
      }
      await backgroundWork.settled();
    }));

  it('applies the actions of a turn once when the server restarts while its commands go out', () =>
    withTurns(async (h) => {
      const id = await backlogOf(h);
      const milestone = await h.seedMilestone(id, 1);
      await h.seedTask(id, 'going', { milestoneId: milestone.id, runKey: 'going-1', status: 'running' });
      h.agent.script = [
        turnResult('On it.', addTask('extra', { milestone: 1 }), { action: 'planChat', run: 'going-1', message: 'hi' }),
      ];
      h.failNextSend(new Error('socket closed'));
      await h.say(id, 'tell going to say hi');
      await backgroundWork.settled();

      const [applied] = await h.turnsOf(id);
      expect(applied.status).toBe('applied');
      expect(h.sent).toEqual([]);
      expect((await h.backlogs.tasks(id)).map((task) => task.slug)).toEqual(['going', 'extra']);

      await h.restart();
      await backgroundWork.settled();

      expect((await h.turnsOf(id)).map((turn) => turn.status)).toEqual(['done']);
      expect(h.sent).toEqual([
        { command: expect.objectContaining({ type: 'planChat', run: 'going-1' }), key: `${applied.turnKey}-action-1` },
      ]);
      expect((await h.backlogs.tasks(id)).map((task) => task.slug)).toEqual(['going', 'extra']);
      expect(h.agent.launches).toHaveLength(1);
    }));

  it("fails the turn a machine starts on the last turn's input, shows the reason, and runs it on a person's Resume", () =>
    withTurns(async (h) => {
      const id = await backlogOf(h);
      h.brief.fixed = 'plan the backlog';
      h.agent.script = [turnResult('First.')];
      await h.say(id, 'plan something');
      await backgroundWork.settled();
      await h.say(id, 'and then this');
      await backgroundWork.settled();

      const [, second] = await h.turnsOf(id);
      expect(second).toMatchObject({
        status: 'failed',
        reason: "Not started again: same input as the planner's last turn",
      });
      expect((await h.lines(id)).at(-1)).toContain(
        "planner: This turn failed: Not started again: same input as the planner's last turn",
      );
      expect(h.agent.launches).toHaveLength(1);

      h.agent.script = [turnResult('Second.')];
      await h.planner.resume('one');
      await backgroundWork.settled();
      expect(h.agent.launches).toHaveLength(2);
      expect((await h.turnsOf(id)).map((turn) => turn.status)).toEqual(['done', 'done']);
      expect((await h.lines(id)).at(-1)).toBe('planner: Second.');
    }));

  it('shows a failed turn with its reason, keeps its events, and runs it again with the same events on Resume', () =>
    withTurns(async (h) => {
      const id = await backlogOf(h);
      h.agent.script = ['crash'];
      await h.say(id, 'plan something');
      await backgroundWork.settled();

      const [failed] = await h.turnsOf(id);
      expect(failed.status).toBe('failed');
      expect(failed.reason).toContain("The planner's agent did not finish");
      const lines = await h.lines(id);
      expect(lines[1]).toContain('planner: This turn failed: ');
      expect((await h.chat.lastMessages(id, 10)).messages.map((message) => message.kind)).toEqual([
        'message',
        'failed',
      ]);
      expect(h.shown.filter((entry) => entry.turn).map((entry) => entry.turn?.status)).toEqual(['running', 'failed']);
      expect(h.shown.at(-1)?.turn).toMatchObject({ status: 'failed', reason: failed.reason });
      expect(h.workspace.closed).toEqual([failed.turnKey]);

      await h.tick();
      await backgroundWork.settled();
      expect(h.agent.launches).toHaveLength(1);

      h.agent.script = [turnResult('Here is the plan.')];
      await h.planner.resume('one');
      await backgroundWork.settled();
      expect((await h.turnsOf(id)).map((turn) => [turn.turnKey, turn.status])).toEqual([[failed.turnKey, 'done']]);
      expect((await h.chat.itemsOfTurn(failed.turnKey)).messages.map((message) => message.text)).toEqual([
        'plan something',
      ]);
      expect((await h.lines(id)).at(-1)).toBe('planner: Here is the plan.');
    }));

  describe('a milestone whose work is done', () => {
    /** Milestone 1 active with one merged task, and milestone 2 queued behind it. */
    async function twoMilestones(h: Harness): Promise<{ id: number; first: number }> {
      const id = await backlogOf(h);
      const first = (await h.seedMilestone(id, 1)).id as number;
      await h.seedTask(id, 'a', { milestoneId: first, status: 'merged' });
      const second = await h.seedMilestone(id, 2, 'queued');
      await h.backlogs.saveMilestone({ ...second, queuedAfterId: first });
      return { id, first };
    }

    const readyEvents = async (h: Harness, id: number) =>
      (await h.backlogs.events(id, 100)).filter((event) => event.kind === 'milestone-ready');

    const statuses = async (h: Harness, id: number) =>
      (await h.backlogs.milestones(id)).map((milestone) => milestone.status);

    it('is accepted by the planner on milestone-ready, and the queued milestone starts', () =>
      withTurns(async (h) => {
        const { id } = await twoMilestones(h);
        h.agent.script = [turnResult('All done.', { action: 'acceptMilestone', milestone: 1 })];
        await h.tick();
        await backgroundWork.settled();

        expect(await statuses(h, id)).toEqual(['accepted', 'active']);
      }));

    it('is told again after the planner added a task that merged while main was pending, and is then accepted', () =>
      withTurns(async (h) => {
        const { id, first } = await twoMilestones(h);
        h.agent.script = [turnResult('A point is missing.', addTask('fix', { milestone: 1 }))];
        await h.tick();
        await backgroundWork.settled();
        expect(await statuses(h, id)).toEqual(['active', 'queued']);

        const fix = (await h.backlogs.tasks(id)).find((task) => task.slug === 'fix')!;
        await h.backlogs.saveTask({ ...fix, status: 'merged', milestoneId: first });
        h.fake.setHead('acme/web', 'fix-merged');
        h.setMain('web', 'pending');
        await h.tick();
        expect(await readyEvents(h, id)).toHaveLength(1);

        h.setMain('web');
        h.agent.script = [turnResult('Now it is done.', { action: 'acceptMilestone', milestone: 1 })];
        await h.tick();
        await backgroundWork.settled();
        expect(await readyEvents(h, id)).toHaveLength(2);

        expect(await statuses(h, id)).toEqual(['accepted', 'active']);
      }));

    it('keeps the event of a turn that failed for the turn that is run again', () =>
      withTurns(async (h) => {
        const { id } = await twoMilestones(h);
        h.agent.script = ['crash'];
        await h.tick();
        await backgroundWork.settled();
        const [failed] = await h.turnsOf(id);
        expect(failed.status).toBe('failed');
        expect(await statuses(h, id)).toEqual(['active', 'queued']);

        h.agent.script = [turnResult('All done.', { action: 'acceptMilestone', milestone: 1 })];
        await h.planner.resume('one');
        await backgroundWork.settled();

        expect((await h.chat.itemsOfTurn(failed.turnKey)).events.map((event) => event.kind)).toEqual([
          'milestone-ready',
        ]);
        expect(await statuses(h, id)).toEqual(['accepted', 'active']);
      }));
  });

  it("gives the items of a failed turn to the turn a person's message starts, and leaves nothing to Resume", () =>
    withTurns(async (h) => {
      const id = await backlogOf(h);
      await h.backlogs.recordEvent(id, 'task-merged:a', 'task-merged', { slug: 'a' });
      h.agent.script = ['crash'];
      await h.tick();
      await backgroundWork.settled();
      const [failed] = await h.turnsOf(id);
      expect(failed.status).toBe('failed');

      h.agent.script = [turnResult('Hello.')];
      await h.say(id, 'are you there?');
      await backgroundWork.settled();
      const ofOne = await h.turnsOf(id);
      expect(ofOne.map((turn) => turn.status)).toEqual(['failed', 'done']);
      const takenByNew = await h.chat.itemsOfTurn(ofOne[1].turnKey);
      expect(takenByNew.events.map((event) => event.eventKey)).toEqual(['task-merged:a']);
      expect(takenByNew.messages.map((message) => message.text)).toEqual(['are you there?']);
      expect(await h.chat.itemsOfTurn(failed.turnKey)).toEqual({ messages: [], events: [] });
      await expect(h.planner.resume('one')).rejects.toBeInstanceOf(NoFailedTurn);
    }));

  it('a turn after a failed one takes its events and lets the next event start a turn by itself', () =>
    withTurns(async (h) => {
      const id = await backlogOf(h);
      await h.backlogs.recordEvent(id, 'task-merged:a', 'task-merged', { slug: 'a' });
      h.agent.script = ['crash'];
      await h.say(id, 'first');
      await backgroundWork.settled();

      h.agent.script = [turnResult('Hello.')];
      await h.say(id, 'second');
      await backgroundWork.settled();
      const ofOne = await h.turnsOf(id);
      expect(ofOne.map((turn) => turn.status)).toEqual(['failed', 'done']);
      const takenByNew = await h.chat.itemsOfTurn(ofOne[1].turnKey);
      expect(takenByNew.events.map((event) => event.eventKey)).toEqual(['task-merged:a']);
      expect(takenByNew.messages.map((message) => message.text)).toEqual(['first', 'second']);

      h.agent.script = [turnResult('Red main read.')];
      await h.backlogs.recordEvent(id, 'main-red:1', 'main-red', { repository: 'web' });
      await h.tick();
      await backgroundWork.settled();
      expect((await h.turnsOf(id)).map((turn) => turn.status)).toEqual(['failed', 'done', 'done']);
    }));

  it('reads a merge that a failed turn took once the turn that takes it over is done, and starts its dependent after', () =>
    withTurns(async (h) => {
      const id = await backlogOf(h);
      const milestone = await h.seedMilestone(id, 1);
      await h.seedTask(id, 'a', { milestoneId: milestone.id, status: 'merged' });
      await h.seedTask(id, 'b', { milestoneId: milestone.id, depends: ['a'] });
      await h.backlogs.recordEvent(id, 'task-merged:a', 'task-merged', { slug: 'a' });
      h.agent.script = ['crash'];
      await h.tick();
      await backgroundWork.settled();
      await h.tick();
      expect(h.started()).toEqual([]);
      expect((await h.task(id, 'b')).note).toBe('waits for the planner to read the merge of a');

      h.agent.script = [turnResult('Noted.')];
      await h.say(id, 'carry on');
      await backgroundWork.settled();
      await h.tick();
      expect(h.started()).toEqual(['b']);
    }));

  it("starts a new turn after a failed one only when a new event comes, and gives it the failed turn's items, and wakes stored rows where a later turn followed the failed one", () =>
    withTurns(async (h) => {
      const id = await backlogOf(h);
      h.agent.script = ['crash'];
      await h.say(id, 'plan something');
      await backgroundWork.settled();
      const [failed] = await h.turnsOf(id);
      expect(failed.status).toBe('failed');
      await h.tick();
      await backgroundWork.settled();
      expect(h.agent.launches).toHaveLength(1);

      h.agent.script = [turnResult('Here it is.')];
      await h.backlogs.recordEvent(id, 'main-red:1', 'main-red', { repository: 'web' });
      await h.tick();
      await backgroundWork.settled();
      expect(h.agent.launches).toHaveLength(2);
      const ofOne = await h.turnsOf(id);
      expect(ofOne.map((turn) => turn.status)).toEqual(['failed', 'done']);
      const takenByNew = await h.chat.itemsOfTurn(ofOne[1].turnKey);
      expect(takenByNew.messages.map((message) => message.text)).toEqual(['plan something']);
      expect(takenByNew.events.map((event) => event.eventKey)).toEqual([
        'main-red:1',
        'main-green:web:acme/web-head-0',
      ]);
      expect(await h.chat.itemsOfTurn(failed.turnKey)).toEqual({ messages: [], events: [] });

      const other = (await h.seedBacklog('two')).id as number;
      const base = { backlogId: other, reason: '', nextTryAt: null, createdAt: h.db.clock.iso() };
      await h.chat.addPersonMessage(other, 'old', 'm-old', []);
      await h.chat.takeInto(other, 'turn-a');
      await h.chat.saveTurn({ ...base, turnKey: 'turn-a', status: 'failed' });
      await h.chat.saveTurn({ ...base, turnKey: 'turn-b', status: 'done' });
      await h.backlogs.recordEvent(other, 'main-red:2', 'main-red', { repository: 'web' });
      h.agent.script = [turnResult('Read both.')];
      await h.tick();
      await backgroundWork.settled();
      const turns = await h.turnsOf(other);
      expect(turns).toHaveLength(3);
      const taken = await h.chat.itemsOfTurn(turns[2].turnKey);
      expect(taken.events.map((event) => event.eventKey)).toEqual(['main-red:2', 'main-green:web:acme/web-head-0']);
      expect(taken.messages.map((message) => message.text)).toEqual(['old']);
      expect(turns[0]).toMatchObject({ turnKey: 'turn-a', status: 'failed' });
      expect(await h.chat.itemsOfTurn('turn-a')).toEqual({ messages: [], events: [] });
    }));

  it("passes on once the question of a failed turn that a person's message took over and left", () =>
    withTurns(async (h) => {
      const id = await backlogOf(h);
      const milestone = await h.seedMilestone(id, 1);
      await h.seedTask(id, 'going', { milestoneId: milestone.id, runKey: 'going-1', status: 'running' });
      const run = (await h.runs.findRun('going-1')) ?? h.runs.newWaitingRun('going-1', null, 'owner');
      writeRunState(run, { status: 'waiting', currentStep: 'research', facts: { asksPlanner: true } });
      await storeRun(h.runs, run);
      const documents = h.db.app.get(DocumentRepository);
      await documents.putDocument(run, 'questions', '- Which store?\n');
      const facts = { slug: 'going', runKey: 'going-1', questionId: 'Which store?', question: 'Which store?' };
      await h.backlogs.recordEvent(id, 'asks-planner:going-1:1:abc', 'run-asks-planner', facts);
      h.agent.script = ['crash'];
      await h.tick();
      await backgroundWork.settled();

      h.agent.script = [turnResult('Noted.')];
      await h.say(id, 'hello');
      await backgroundWork.settled();

      const passed = ARTIFACTS.passedOn.parse((await documents.latestBody('going-1', ARTIFACTS.passedOn.kind)) ?? '[]');
      expect(passed.map((entry) => entry.question)).toEqual(['Which store?']);
      const left = (await h.lines(id)).filter((line) => line.includes('My turn ended without answering the question'));
      expect(left).toHaveLength(1);
    }));

  it('does not touch the turns a stop left until the API server starts the planner', () =>
    withTurns(async (h) => {
      const id = await backlogOf(h);
      await h.chat.addPersonMessage(id, 'plan it', 'm1', []);
      await h.openTurn(id, 'turn-a');
      await h.planner.onModuleDestroy();
      h.restartWithoutStart();
      await backgroundWork.settled();
      expect(h.agent.launches).toHaveLength(0);
      expect((await h.chat.findTurn('turn-a'))?.status).toBe('running');
    }));

  it('closes the rows a stop left open before it runs a running turn again, and keeps their cost', () =>
    withTurns(async (h) => {
      const id = await backlogOf(h);
      await h.chat.addPersonMessage(id, 'plan it', 'm1', []);
      await h.openTurn(id, 'turn-a');
      const open = await h.leaveOpen('turn-a', 0.3);
      await h.planner.onModuleDestroy();
      await h.restart();
      await backgroundWork.settled();

      const rows = await h.logOf('turn-a');
      expect(rows.find((row) => row.id === open)).toMatchObject({
        endKind: 'failed',
        errorText: 'process died',
        ownUsd: 0.3,
      });
      expect(rows).toHaveLength(2);
      expect(rows.at(-1)).toMatchObject({ endKind: 'done' });
      expect((await h.chat.findTurn('turn-a'))?.usd).toBeCloseTo(0.8);
    }));

  it('leaves the rows of a turn that waits for its next try as they are', () =>
    withTurns(async (h) => {
      const id = await backlogOf(h);
      await h.chat.addPersonMessage(id, 'plan it', 'm1', []);
      await h.openTurn(id, 'turn-a');
      const open = await h.leaveOpen('turn-a', 0.3);
      const turn = (await h.chat.findTurn('turn-a'))!;
      await h.chat.saveTurn({
        ...turn,
        status: 'waiting',
        nextTryAt: new Date(h.db.clock.now() + 60_000).toISOString(),
      });
      await h.restart();
      await backgroundWork.settled();
      expect((await h.logOf('turn-a')).find((row) => row.id === open)).toMatchObject({ endKind: 'running' });
    }));

  it('shows the next try of a turn that waits for a usage limit and runs it again then, with the visit it spent recorded', () =>
    withTurns(
      async (h) => {
        jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
        const id = await backlogOf(h);
        h.agent.script = ['limit', 'limit'];
        await h.say(id, 'plan something');
        await backgroundWork.settled();

        expect(h.agent.launches.map((launch) => launch.runtime)).toEqual(['claude', 'codex']);
        const [waiting] = await h.turnsOf(id);
        expect(waiting).toMatchObject({ status: 'waiting', tokensIn: 20, tokensOut: 10, usd: 0.5 });
        expect(waiting.nextTryAt).toBe(new Date(h.db.clock.now() + 60 * 60_000).toISOString());
        expect(waiting.reason).toContain('limit');
        expect(h.shown.at(-1)?.turn).toMatchObject({ status: 'waiting', nextTryAt: waiting.nextTryAt });
        expect(await h.lines(id)).toEqual(['person: plan something']);

        h.agent.script = [turnResult('Back at it.')];
        await jest.advanceTimersByTimeAsync(59 * 60_000);
        h.db.clock.advance(59 * 60_000);
        await backgroundWork.settled();
        expect(h.agent.launches).toHaveLength(2);

        h.db.clock.advance(60_000);
        await jest.advanceTimersByTimeAsync(60_000);
        await backgroundWork.settled();
        expect(h.agent.launches).toHaveLength(3);
        expect((await h.turnsOf(id)).map((turn) => turn.status)).toEqual(['done']);
        expect((await h.lines(id)).at(-1)).toBe('planner: Back at it.');
      },
      { AGENTS_BACKLOG_PLAN: 'claude:m-claude,codex:m-codex' },
    ));

  it('waits for the next try of a code host that does not answer when the worktrees are fetched, and runs the same turn then, after a restart too', () =>
    withTurns(async (h) => {
      jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
      const id = await backlogOf(h);
      const fiveMinutes = 5 * 60_000;
      const first = new HostUnavailable(
        'github.com',
        'Could not resolve host: github.com',
        new Date(h.db.clock.now() + fiveMinutes).toISOString(),
      );
      h.failNextOpen(first);
      await h.say(id, 'plan something');
      await backgroundWork.settled();

      const [waiting] = await h.turnsOf(id);
      expect(waiting).toMatchObject({ status: 'waiting', nextTryAt: first.retryAt, reason: first.message });
      expect(h.shown.at(-1)?.turn).toMatchObject({ status: 'waiting', nextTryAt: first.retryAt });
      expect(await h.lines(id)).toEqual(['person: plan something']);
      expect((await h.chat.lastMessages(id, 10)).messages.map((message) => message.kind)).toEqual(['message']);
      expect(h.agent.launches).toEqual([]);

      const second = new HostUnavailable(
        'github.com',
        'Could not resolve host: github.com',
        new Date(h.db.clock.now() + 2 * fiveMinutes).toISOString(),
      );
      h.failNextOpen(second);
      h.db.clock.advance(fiveMinutes);
      await jest.advanceTimersByTimeAsync(fiveMinutes);
      await backgroundWork.settled();
      expect(await h.turnsOf(id)).toMatchObject([
        { turnKey: waiting.turnKey, status: 'waiting', nextTryAt: second.retryAt, reason: second.message },
      ]);

      await h.restart();
      h.agent.script = [turnResult('Back at it.')];
      h.db.clock.advance(fiveMinutes);
      await jest.advanceTimersByTimeAsync(fiveMinutes);
      await backgroundWork.settled();

      expect((await h.turnsOf(id)).map((turn) => [turn.turnKey, turn.status])).toEqual([[waiting.turnKey, 'done']]);
      expect((await h.chat.itemsOfTurn(waiting.turnKey)).messages.map((message) => message.text)).toEqual([
        'plan something',
      ]);
      expect(h.agent.launches).toHaveLength(1);
      expect((await h.lines(id)).at(-1)).toBe('planner: Back at it.');
    }));

  it('keeps an applied turn applied when the code host does not answer while its commands go out, and sends each command once at the next try', () =>
    withTurns(async (h) => {
      jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
      const id = await backlogOf(h);
      const milestone = await h.seedMilestone(id, 1);
      await h.seedTask(id, 'going', { milestoneId: milestone.id, runKey: 'going-1', status: 'running' });
      h.agent.script = [
        turnResult('On it.', addTask('extra', { milestone: 1 }), { action: 'planChat', run: 'going-1', message: 'hi' }),
      ];
      const fiveMinutes = 5 * 60_000;
      const retryAt = new Date(h.db.clock.now() + fiveMinutes).toISOString();
      h.failNextSend(new HostUnavailable('github.com', 'HTTP 503', retryAt));
      await h.say(id, 'tell going to say hi');
      await backgroundWork.settled();

      const [applied] = await h.turnsOf(id);
      expect(applied).toMatchObject({ status: 'applied', nextTryAt: retryAt });
      expect(h.sent).toEqual([]);
      expect((await h.chat.lastMessages(id, 10)).messages.map((message) => message.kind)).not.toContain('failed');
      expect((await h.backlogs.tasks(id)).map((task) => task.slug)).toEqual(['going', 'extra']);

      h.db.clock.advance(fiveMinutes);
      await jest.advanceTimersByTimeAsync(fiveMinutes);
      await backgroundWork.settled();

      expect((await h.turnsOf(id)).map((turn) => turn.status)).toEqual(['done']);
      expect(h.sent).toEqual([
        { command: expect.objectContaining({ type: 'planChat', run: 'going-1' }), key: `${applied.turnKey}-action-1` },
      ]);
      expect((await h.backlogs.tasks(id)).map((task) => task.slug)).toEqual(['going', 'extra']);
      expect(h.agent.launches).toHaveLength(1);
    }));

  it('answers that an applied turn waiting on the code host waits, and sends its commands once at the next try without launching the planner again', () =>
    withTurns(async (h) => {
      jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
      const id = await backlogOf(h);
      const milestone = await h.seedMilestone(id, 1);
      await h.seedTask(id, 'going', { milestoneId: milestone.id, runKey: 'going-1', status: 'running' });
      h.agent.script = [turnResult('On it.', { action: 'planChat', run: 'going-1', message: 'hi' })];
      const fiveMinutes = 5 * 60_000;
      const retryAt = new Date(h.db.clock.now() + fiveMinutes).toISOString();
      h.failNextSend(new HostUnavailable('github.com', 'HTTP 503', retryAt));
      await h.say(id, 'tell going to say hi');
      await backgroundWork.settled();
      const [applied] = await h.turnsOf(id);
      expect(applied).toMatchObject({ status: 'applied', nextTryAt: retryAt });

      await expect(h.planner.resume('one')).rejects.toBeInstanceOf(NoFailedTurn);
      await h.restart();
      await backgroundWork.settled();
      expect(h.sent).toEqual([]);

      h.db.clock.advance(fiveMinutes);
      await jest.advanceTimersByTimeAsync(fiveMinutes);
      await backgroundWork.settled();
      expect(h.sent).toHaveLength(1);
      expect((await h.turnsOf(id)).map((turn) => turn.status)).toEqual(['done']);
      expect(h.agent.launches).toHaveLength(1);
    }));

  it('shows no next try for an applied turn whose try after a host outage fails for another reason', () =>
    withTurns(async (h) => {
      jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
      const id = await backlogOf(h);
      const milestone = await h.seedMilestone(id, 1);
      await h.seedTask(id, 'going', { milestoneId: milestone.id, runKey: 'going-1', status: 'running' });
      h.agent.script = [turnResult('On it.', { action: 'planChat', run: 'going-1', message: 'hi' })];
      const fiveMinutes = 5 * 60_000;
      const retryAt = new Date(h.db.clock.now() + fiveMinutes).toISOString();
      h.failNextSend(new HostUnavailable('github.com', 'HTTP 503', retryAt));
      await h.say(id, 'tell going to say hi');
      await backgroundWork.settled();
      expect((await h.turnsOf(id))[0]).toMatchObject({ status: 'applied', nextTryAt: retryAt });

      h.failNextSend(new Error('socket closed'));
      h.db.clock.advance(fiveMinutes);
      await jest.advanceTimersByTimeAsync(fiveMinutes);
      await backgroundWork.settled();

      expect((await h.turnsOf(id))[0]).toMatchObject({ status: 'applied', nextTryAt: null });
      expect((await h.chat.lastMessages(id, 10)).messages.map((message) => message.kind)).toContain('failed');
      expect(h.shown.at(-1)?.turn).toMatchObject({ status: 'applied', nextTryAt: null });
    }));

  it("answers a run's question from a person's reply in the chat at the next turn", () =>
    withTurns(async (h) => {
      const id = await backlogOf(h);
      const milestone = await h.seedMilestone(id, 1);
      await h.seedTask(id, 'going', { milestoneId: milestone.id, runKey: 'going-1', status: 'running' });
      const said = await h.chat.addPersonMessage(id, 'going should use the queue', 'message:queue', []);
      h.agent.script = [
        turnResult('', {
          action: 'answerRun',
          run: 'going-1',
          answers: [{ id: 'q1', body: 'Use the queue' }],
          source: 'person',
          personMessage: said?.id,
        }),
      ];
      h.planner.wake(id);
      await backgroundWork.settled();
      const [turn] = await h.turnsOf(id);
      expect(h.sent).toEqual([
        {
          command: {
            type: 'answer',
            run: 'going-1',
            answers: [{ id: 'q1', body: 'Use the queue' }],
            source: 'person',
            personMessage: said?.id,
          },
          key: `${turn.turnKey}-action-0`,
        },
      ]);
    }));

  it('starts the fix task of a red main, and holds a task that is not started until the fix merges', () =>
    withTurns(async (h) => {
      const id = await backlogOf(h);
      const milestone = await h.seedMilestone(id, 1);
      await h.seedTask(id, 'feature', { milestoneId: milestone.id });
      h.setMain('web', 'red');
      h.agent.script = [turnResult('Main is red, so I added a fix.', addTask('fix-main', { fixesMain: 'web' }))];
      await h.tick();
      await backgroundWork.settled();
      expect(h.agent.launches).toHaveLength(1);
      expect(h.started()).toEqual(['feature']);

      await h.seedTask(id, 'later', { milestoneId: milestone.id });
      await h.tick();
      expect(h.started()).toEqual(['feature', 'fix-main']);
      expect((await h.task(id, 'later')).note).toBe('waits for fix-main, which fixes the main of web');
    }));

  it('holds a dependent of a merged task until the planner has read the merge, then starts it', () =>
    withTurns(async (h) => {
      const id = await backlogOf(h);
      const milestone = await h.seedMilestone(id, 1);
      await h.seedTask(id, 'a', { milestoneId: milestone.id, status: 'merged' });
      await h.seedTask(id, 'b', { milestoneId: milestone.id, depends: ['a'] });
      await h.backlogs.recordEvent(id, 'task-merged:a', 'task-merged', { slug: 'a' });
      let release = (): void => undefined;
      h.agent.gate = new Promise<void>((resolve) => (release = resolve));
      await h.tick();
      await launched(h, 1);
      expect(h.started()).toEqual([]);
      expect((await h.task(id, 'b')).note).toBe('waits for the planner to read the merge of a');

      h.agent.gate = null;
      release();
      await backgroundWork.settled();
      await h.tick();
      expect(h.started()).toEqual(['b']);
    }));
});
