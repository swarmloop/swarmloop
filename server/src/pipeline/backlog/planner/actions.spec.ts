import { ConflictException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { BacklogTurnAction } from '../../../agent-result/definitions/backlog-turn';
import { turnResult, withPlanner } from './planner-scenarios.spec-helpers';
import { keepOneActiveMilestone, milestonesWithTasks } from '../scheduling/rules';
import { backlogText } from './turns/turn-lines';

describe('PlannerTurnActions', () => {
  it('lands each backlog action through the service, recorded as the planner in the turn', () =>
    withPlanner(async (harness) => {
      const { backlogId } = await harness.seed();
      await harness.turns.apply(
        'alpha',
        'turn-1',
        turnResult(
          'Done.',
          { action: 'addMilestone', title: 'Second', goal: 'More' },
          { action: 'recordDecision', text: 'Use the helper' },
          {
            action: 'addTasks',
            tasks: [
              { id: 'one', title: 'One', description: 'D', repositories: ['web'], milestone: 1, files: ['one.ts'] },
            ],
          },
          { action: 'addItem', id: 'item', title: 'Item', description: 'D' },
          { action: 'pause' },
        ),
      );
      const facts = await harness.actionFacts(backlogId);
      expect(facts.map((fact) => [fact.action, fact.via, fact.turn, fact.who])).toEqual([
        ['add milestone', 'the planner', 'turn-1', 'owner'],
        ['record decision', 'the planner', 'turn-1', 'owner'],
        ['add tasks', 'the planner', 'turn-1', 'owner'],
        ['add item', 'the planner', 'turn-1', 'owner'],
        ['pause', 'the planner', 'turn-1', 'owner'],
      ]);
      expect((await harness.tasks(backlogId)).map((task) => task.slug)).toEqual(['one', 'item']);
      expect((await harness.chat.findTurn('turn-1'))?.status).toBe('done');
    }));

  it('adds a milestone queued behind the last one, and writes the say message with no proposal', () =>
    withPlanner(async (harness) => {
      const { backlogId } = await harness.seed();
      await harness.turns.apply(
        'alpha',
        'turn-1',
        turnResult('M2 is queued.', { action: 'addMilestone', title: 'Second', goal: 'G' }),
      );
      await harness.turns.apply('alpha', 'turn-2', turnResult('Nothing to change.'));
      const { messages } = await harness.chat.lastMessages(backlogId, 10);
      expect(messages.map((message) => [message.author, message.text, message.offers, message.turn])).toEqual([
        ['planner', 'M2 is queued.', [], 'turn-1'],
        ['planner', 'Nothing to change.', [], 'turn-2'],
      ]);
      const milestones = await harness.backlogs.milestones(backlogId);
      expect(milestones.map((milestone) => [milestone.status, milestone.queuedAfterId ?? null])).toEqual([
        ['active', null],
        ['queued', milestones[0].id],
      ]);
    }));

  it('adds a milestone and its tasks in one answer under the number the turn gave', () =>
    withPlanner(async (harness) => {
      const { backlogId } = await harness.seed();
      expect(await harness.backlogs.nextMilestoneNumber(backlogId)).toBe(2);
      await harness.turns.apply(
        'alpha',
        'turn-1',
        turnResult(
          'Added M2 with its tasks.',
          { action: 'addMilestone', title: 'Second', goal: 'G' },
          { action: 'addMilestone', title: 'Third', goal: 'G' },
          {
            action: 'addTasks',
            tasks: [
              { id: 'two-a', title: 'A', description: 'D', repositories: ['web'], milestone: 2, files: ['a.ts'] },
              { id: 'three-a', title: 'B', description: 'D', repositories: ['web'], milestone: 3, files: ['b.ts'] },
            ],
          },
        ),
      );
      expect((await harness.backlogs.milestones(backlogId)).map((milestone) => milestone.status)).toEqual([
        'active',
        'queued',
        'queued',
      ]);
      const milestones = await harness.backlogs.milestones(backlogId);
      const byNumber = new Map(milestones.map((milestone) => [milestone.id, milestone.number]));
      expect(
        (await harness.tasks(backlogId)).map((task) => [task.slug, byNumber.get(task.milestoneId as number)]),
      ).toEqual([
        ['two-a', 2],
        ['three-a', 3],
      ]);
    }));

  it('puts a fix task given after an acceptance, with no milestone, into the milestone the acceptance started', () =>
    withPlanner(async (harness) => {
      const { backlogId, milestoneId } = await harness.seed();
      await harness.task(backlogId, milestoneId, 'done-one', { status: 'merged' });
      await harness.turns.apply(
        'alpha',
        'turn-1',
        turnResult(
          'Accepted M1; M2 follows.',
          { action: 'addMilestone', title: 'Second', goal: 'G' },
          {
            action: 'addTasks',
            tasks: [
              { id: 'two-a', title: 'A', description: 'D', repositories: ['web'], milestone: 2, files: ['a.ts'] },
            ],
          },
          { action: 'acceptMilestone', milestone: 1 },
          {
            action: 'addTasks',
            tasks: [
              { id: 'fix', title: 'Fix', description: 'D', repositories: ['web'], files: ['f.ts'], fixesMain: 'web' },
            ],
          },
        ),
      );
      const milestones = await harness.backlogs.milestones(backlogId);
      expect(milestones.map((milestone) => milestone.status)).toEqual(['accepted', 'active']);
      const fix = (await harness.tasks(backlogId)).find((task) => task.slug === 'fix');
      expect(fix?.milestoneId).toBe(milestones[1].id);
    }));

  it('writes nothing of a turn when one of its actions fails for a reason that is not a refusal', () =>
    withPlanner(async (harness) => {
      const { backlogId } = await harness.seed();
      const run = harness.calls.run.bind(harness.calls);
      jest.spyOn(harness.calls, 'run').mockImplementation(async (call, action) => {
        if (action.action === 'pause') throw new Error('the disk is full');
        return run(call, action);
      });
      await expect(
        harness.turns.apply(
          'alpha',
          'turn-1',
          turnResult('Said.', { action: 'recordDecision', text: 'd' }, { action: 'pause' }),
        ),
      ).rejects.toThrow('the disk is full');
      expect(await harness.backlogs.decisions(backlogId)).toEqual([]);
      expect(await harness.lines(backlogId)).toEqual([]);
      expect(await harness.chat.findTurn('turn-1')).toBeNull();
    }));

  it('sends the run commands after the write with the key of their place, and a rerun resends them and writes nothing twice', () =>
    withPlanner(async (harness) => {
      const { backlogId } = await harness.seed();
      await harness.task(backlogId, null, 'going', { runKey: 'going-1', status: 'running' });
      const result = turnResult(
        'Answered.',
        { action: 'recordDecision', text: 'd' },
        { action: 'answerRun', run: 'going-1', answers: [{ body: 'yes' }], source: 'planner' },
        { action: 'planChat', run: 'going-1', message: 'use the helper' },
      );
      harness.failNext(new Error('the server is restarting'));
      await expect(harness.turns.apply('alpha', 'turn-1', result)).rejects.toThrow('restarting');
      expect((await harness.chat.findTurn('turn-1'))?.status).toBe('applied');
      expect(harness.sent).toEqual([]);

      await harness.turns.apply('alpha', 'turn-1', result);
      expect(harness.sent.map(({ command, owner, key }) => [command.type, owner, key])).toEqual([
        ['answer', 'owner', 'turn-1-action-1'],
        ['planChat', 'owner', 'turn-1-action-2'],
      ]);
      expect((await harness.chat.findTurn('turn-1'))?.status).toBe('done');
      expect(await harness.backlogs.decisions(backlogId)).toHaveLength(1);
      expect(await harness.lines(backlogId)).toEqual(['Answered.']);
      expect((await harness.actionFacts(backlogId)).filter((fact) => fact.turn === 'turn-1')).toHaveLength(3);

      await harness.turns.apply('alpha', 'turn-1', result);
      expect(harness.sent).toHaveLength(2);
    }));

  it("records who decided an answer to a run, and for a relay the person's message that holds the words", () =>
    withPlanner(async (harness) => {
      const { backlogId } = await harness.seed();
      await harness.task(backlogId, null, 'going', { runKey: 'going-1', status: 'running' });
      const said = await harness.chat.addPersonMessage(backlogId, 'use the queue', 'message:queue', []);
      await harness.chat.takeInto(backlogId, 'turn-1');
      const answers = [{ body: 'use the queue' }];
      await harness.turns.apply(
        'alpha',
        'turn-1',
        turnResult(
          '',
          { action: 'answerRun', run: 'going-1', answers, source: 'planner' },
          { action: 'answerRun', run: 'going-1', answers, source: 'person', personMessage: said?.id },
        ),
      );

      const facts = (await harness.actionFacts(backlogId)).filter((fact) => fact.command === 'answer');
      expect(facts.map(({ source, message }) => [source, message])).toEqual([
        ['planner', undefined],
        ['person', String(said?.id)],
      ]);
    }));

  it('shows the reason of a pass-on as an info line, records no decision, and sends one passOn command', () =>
    withPlanner(async (harness) => {
      const { backlogId } = await harness.seed();
      await harness.task(backlogId, null, 'going', { runKey: 'going-1', status: 'running' });
      await harness.turns.apply(
        'alpha',
        'turn-1',
        turnResult('', { action: 'passQuestion', run: 'going-1', question: 'Which?', reason: 'Only you can choose.' }),
      );
      expect(await harness.lines(backlogId)).toEqual(['Only you can choose.']);
      expect(await harness.backlogs.decisions(backlogId)).toEqual([]);
      expect(harness.sent.map(({ command, key }) => [command, key])).toEqual([
        [{ type: 'passOn', run: 'going-1', question: 'Which?', line: 'Only you can choose.' }, 'turn-1-action-0'],
      ]);
    }));

  it('names a refused action once in check, and drops it with a chat line in apply, the other actions going on', () =>
    withPlanner(async (harness) => {
      const { backlogId } = await harness.seed(['web']);
      const result = turnResult(
        'Planned.',
        {
          action: 'addTasks',
          tasks: [
            {
              id: 'far',
              title: 'F',
              description: 'D',
              repositories: ['elsewhere'],
              milestone: 1,
              files: ['far.ts'],
            },
          ],
        },
        { action: 'recordDecision', text: 'kept' },
      );
      const named = await harness.turns.check('alpha', 'turn-1', result);
      expect(named).toEqual([
        'add far: elsewhere is not a repository of this backlog: ask the person in the chat to add it to the backlog',
      ]);
      expect(await harness.backlogs.decisions(backlogId)).toEqual([]);
      expect(await harness.lines(backlogId)).toEqual([]);
      expect(await harness.chat.findTurn('turn-1')).toBeNull();

      await harness.turns.apply('alpha', 'turn-1', result);
      expect(await harness.lines(backlogId)).toEqual(['Planned.', `I did not ${named[0]}`]);
      expect((await harness.backlogs.decisions(backlogId)).map((decision) => decision.text)).toEqual(['kept']);
      expect(await harness.turns.check('alpha', 'turn-1', turnResult('Fine.'))).toEqual([]);
    }));

  it('drops an action with a wrong field with the schema reason that names the field, the other actions going on', () =>
    withPlanner(async (harness) => {
      const { backlogId } = await harness.seed(['web']);
      const result = turnResult(
        'Planned.',
        { action: 'addTasks', tasks: [{ id: 'bad', title: 'B', description: 'D', proof: '' as never }] },
        { action: 'recordDecision', text: 'kept' },
      );
      const [named] = await harness.turns.check('alpha', 'turn-1', result);
      expect(named).toContain('"[0].proof" must be an array');
      await harness.turns.apply('alpha', 'turn-1', result);
      expect(await harness.tasks(backlogId)).toEqual([]);
      expect((await harness.backlogs.decisions(backlogId)).map((decision) => decision.text)).toEqual(['kept']);
    }));

  it('turns a refusal of b01 into a plain reason and a command that a run refuses into a chat line', () =>
    withPlanner(async (harness) => {
      const { backlogId } = await harness.seed();
      await harness.task(backlogId, null, 'going', { runKey: 'going-1', status: 'running' });
      harness.failNext(new ConflictException('going-1 is not waiting for an answer'));
      await harness.turns.apply(
        'alpha',
        'turn-1',
        turnResult('', { action: 'acceptMilestone', milestone: 7 }, { action: 'stop', run: 'going-1' }),
      );
      expect(await harness.lines(backlogId)).toEqual([
        'I did not accept milestone M7: no milestone M7',
        'going-1 refused the command: going-1 is not waiting for an answer',
      ]);
      expect((await harness.chat.findTurn('turn-1'))?.status).toBe('done');
    }));

  it('shows the reason of a recorded decision as an info line, and writes no line for one without a reason', () =>
    withPlanner(async (harness) => {
      const { backlogId } = await harness.seed();
      await harness.turns.apply(
        'alpha',
        'turn-1',
        turnResult(
          '',
          { action: 'recordDecision', text: 'Use the helper', reason: 'the helper already exists' },
          { action: 'recordDecision', text: 'Keep the names' },
        ),
      );
      expect(await harness.lines(backlogId)).toEqual(['the helper already exists']);
      expect((await harness.chat.lastMessages(backlogId, 10)).messages.map((message) => message.kind)).toEqual([
        'info',
      ]);
      expect((await harness.backlogs.decisions(backlogId)).map((decision) => decision.text)).toEqual([
        'Use the helper',
        'Keep the names',
      ]);
    }));
  it('records a decision that holds until the milestone the turn names is accepted', () =>
    withPlanner(async (harness) => {
      const { backlogId } = await harness.seed();
      await harness.turns.apply(
        'alpha',
        'turn-1',
        turnResult('', { action: 'recordDecision', text: 'Keep the queue until M1 ends', milestone: 1 }),
      );
      expect(await harness.backlogs.decisions(backlogId)).toMatchObject([
        { text: 'Keep the queue until M1 ends', milestone: 1 },
      ]);
    }));

  it('an answer writes its reason as an info line and no decision', () =>
    withPlanner(async (harness) => {
      const { backlogId } = await harness.seed();
      await harness.task(backlogId, null, 'going', { runKey: 'going-1', status: 'running' });
      await harness.turns.apply(
        'alpha',
        'turn-1',
        turnResult('', {
          action: 'answerRun',
          run: 'going-1',
          answers: [{ body: 'use the queue' }],
          source: 'planner',
          reason: 'the queue is in place',
        }),
      );
      expect(await harness.lines(backlogId)).toEqual(['the queue is in place']);
      expect(await harness.backlogs.decisions(backlogId)).toEqual([]);
    }));

  it("refuses a decision that names a person's message of another turn, and records one of this turn as the person's", () =>
    withPlanner(async (harness) => {
      const { backlogId } = await harness.seed();
      await harness.chat.addPersonMessage(backlogId, 'an older word', 'message:older', []);
      await harness.chat.takeInto(backlogId, 'turn-0');
      const said = await harness.chat.addPersonMessage(backlogId, 'keep the queue', 'message:queue', []);
      await harness.chat.takeInto(backlogId, 'turn-1');
      const older = (await harness.chat.itemsOfTurn('turn-0')).messages[0];
      await harness.turns.apply(
        'alpha',
        'turn-1',
        turnResult(
          '',
          { action: 'recordDecision', text: 'from another turn', personMessage: older?.id },
          { action: 'recordDecision', text: 'the queue stays', personMessage: said?.id },
        ),
      );
      expect(await harness.backlogs.decisions(backlogId)).toMatchObject([
        { text: 'the queue stays', saidBy: 'person' },
      ]);
    }));

  it('refuses a decision that replaces an unknown line, and leaves the other line it names holding', () =>
    withPlanner(async (harness) => {
      const { backlogId } = await harness.seed();
      await harness.turns.apply(
        'alpha',
        'turn-1',
        turnResult('', { action: 'recordDecision', text: 'first' }, { action: 'recordDecision', text: 'second' }),
      );
      const [first] = await harness.backlogs.decisions(backlogId);
      await harness.turns.apply(
        'alpha',
        'turn-2',
        turnResult('', { action: 'recordDecision', text: 'third', replaces: [first.id as number, 99] }),
      );
      expect((await harness.backlogs.decisions(backlogId)).map((line) => line.text)).toEqual(['first', 'second']);
    }));

  it('ends the old lines up to the named one with andOlder, and shows its reason as an info line', () =>
    withPlanner(async (harness) => {
      const { backlogId } = await harness.seed();
      for (const text of ['old 1', 'old 2', 'old 3']) {
        await harness.backlogs.addDecision({
          backlogId,
          text,
          who: 'owner',
          createdAt: '2026-01-01T00:00:00.000Z',
          saidBy: null,
        });
      }
      await harness.turns.apply(
        'alpha',
        'turn-1',
        turnResult('', { action: 'endDecision', decision: 2, andOlder: true, reason: 'superseded by the queue' }),
      );
      expect((await harness.backlogs.oldDecisions(backlogId)).map((line) => line.text)).toEqual(['old 3']);
      expect(await harness.lines(backlogId)).toEqual(['superseded by the queue']);
    }));

  it('stores an accepted offer of a task on the say message and starts nothing', () =>
    withPlanner(async (harness) => {
      const { backlogId } = await harness.seed();
      await harness.task(backlogId, null, 'idle');
      await harness.turns.apply('alpha', 'turn-1', turnResult('Ready.', { action: 'offerRun', task: 'idle' }));
      const { messages } = await harness.chat.lastMessages(backlogId, 10);
      expect(messages.map((message) => [message.turn, message.offers])).toEqual([['turn-1', [{ task: 'idle' }]]]);
      expect(harness.sent).toEqual([]);
    }));

  it('writes one message with the offer reason when the say is empty, one line per offer', () =>
    withPlanner(async (harness) => {
      const { backlogId } = await harness.seed();
      await harness.task(backlogId, null, 'idle');
      await harness.turns.apply(
        'alpha',
        'turn-1',
        turnResult(
          '',
          { action: 'offerRun', task: 'idle', reason: 'Start idle from the button below.' },
          { action: 'offerRun', task: 'idle' },
        ),
      );
      const { messages } = await harness.chat.lastMessages(backlogId, 10);
      expect(messages.map((message) => [message.text, message.offers])).toEqual([
        ['Start idle from the button below.\noffer to run idle', [{ task: 'idle' }, { task: 'idle' }]],
      ]);
    }));

  const addFix: BacklogTurnAction = {
    action: 'addTasks',
    tasks: [{ id: 'fix', title: 'Fix', description: 'D', repositories: ['web'], milestone: 1, files: ['shared.ts'] }],
  };

  it('moves a task with the position of a changeTask, and the file chain then makes the later task wait for it', () =>
    withPlanner(async (harness) => {
      const { backlogId, milestoneId } = await harness.seed(['web']);
      await harness.task(backlogId, milestoneId, 'cap', { files: ['shared.ts'] });
      await harness.turns.apply(
        'alpha',
        'turn-1',
        turnResult('Moved.', addFix, { action: 'changeTask', task: 'fix', revision: 0, position: 0, depends: [] }),
      );
      const tasks = (await harness.tasks(backlogId)).sort((a, b) => a.position - b.position);
      expect(tasks.map((task) => task.slug)).toEqual(['fix', 'cap']);
      expect(tasks.map((task) => task.depends)).toEqual([[], ['fix']]);
      expect(await harness.lines(backlogId)).toEqual(['Moved.']);
    }));

  it('leaves the active milestone as it is when one answer moves its only task out and back in, and a pass then changes nothing', () =>
    withPlanner(async (harness) => {
      const { backlogId, milestoneId } = await harness.seed(['web']);
      await harness.task(backlogId, milestoneId, 'only');
      await harness.turns.apply(
        'alpha',
        'turn-1',
        turnResult(
          'Out and in.',
          { action: 'changeTask', task: 'only', revision: 0, milestone: null },
          { action: 'changeTask', task: 'only', revision: 1, milestone: 1 },
        ),
      );
      const milestones = await harness.backlogs.milestones(backlogId);
      const tasks = await harness.tasks(backlogId);
      expect(tasks.map((task) => [task.slug, task.milestoneId])).toEqual([['only', milestoneId]]);
      const pass = keepOneActiveMilestone(
        milestones.map((milestone) => ({ ...milestone, id: milestone.id as number })),
        milestonesWithTasks(tasks),
      );
      expect(pass).toEqual([]);
      expect(milestones.map((milestone) => milestone.status)).toEqual(['active']);
    }));

  it('applies a later change at the revision the brief showed of a task an earlier move of the answer renumbered and re-chained', () =>
    withPlanner(async (harness) => {
      const { backlogId, milestoneId } = await harness.seed(['web']);
      await harness.task(backlogId, milestoneId, 'cap', { files: ['shared.ts'], position: 5 });
      await harness.task(backlogId, milestoneId, 'mid', { position: 6 });
      await harness.turns.apply(
        'alpha',
        'turn-1',
        turnResult(
          'Moved and renamed.',
          addFix,
          { action: 'changeTask', task: 'fix', revision: 0, position: 0, depends: [] },
          { action: 'changeTask', task: 'cap', revision: 0, title: 'Cap again' },
        ),
      );
      const tasks = (await harness.tasks(backlogId)).sort((a, b) => a.position - b.position);
      expect(tasks.map((task) => [task.slug, task.position, task.revision, task.depends])).toEqual([
        ['fix', 0, 1, []],
        ['cap', 1, 1, ['fix']],
        ['mid', 2, 0, []],
      ]);
      expect(tasks[1].title).toBe('Cap again');
      expect(await harness.lines(backlogId)).toEqual(['Moved and renamed.']);
    }));

  it('drops a change that a remake committed after the turn read the task, and leaves the task at its revision', () =>
    withPlanner(async (harness) => {
      const { backlogId, milestoneId } = await harness.seed(['web']);
      for (const slug of ['a', 'b', 'c']) await harness.task(backlogId, milestoneId, slug);
      const readDocs = harness.docs.of;
      harness.docs.of = async (names) => {
        harness.docs.of = readDocs;
        // A remake that commits on its own connection: a transaction of the service would wait for the turn's.
        await harness.app
          .get(DataSource)
          .query(`UPDATE runs SET position = 7 WHERE backlog_id = ${backlogId} AND task_id = 'b'`);
        return readDocs(names);
      };
      const change: BacklogTurnAction = { action: 'changeTask', task: 'b', revision: 0, title: 'New' };

      await harness.turns.apply('alpha', 'turn-1', turnResult('Renamed.', change));

      const remade = (await harness.tasks(backlogId)).find(({ slug }) => slug === 'b');
      expect(remade).toMatchObject({ slug: 'b', revision: 0, title: 'b', position: 7 });
      expect((await harness.lines(backlogId)).join('\n')).toContain('b changed since it was read');

      await harness.turns.apply('alpha', 'turn-2', turnResult('Renamed again.', change));

      expect((await harness.tasks(backlogId)).find(({ slug }) => slug === 'b')).toMatchObject({
        revision: 1,
        title: 'New',
      });
    }));

  it('refuses a planner move above a task it waits for with the words a person gets', () =>
    withPlanner(async (harness) => {
      const { backlogId, milestoneId } = await harness.seed(['web']);
      await harness.task(backlogId, milestoneId, 'cap', { files: ['shared.ts'] });
      const waitsForCap: BacklogTurnAction = {
        action: 'addTasks',
        tasks: [
          {
            id: 'fix',
            title: 'Fix',
            description: 'D',
            repositories: ['web'],
            milestone: 1,
            files: ['shared.ts'],
            depends: ['cap'],
          },
        ],
      };
      const result = turnResult('Moved.', waitsForCap, { action: 'changeTask', task: 'fix', revision: 0, position: 0 });
      expect(await harness.turns.check('alpha', 'turn-1', result)).toEqual([
        'change fix: fix waits for cap: it stays below it',
      ]);
      await harness.turns.apply('alpha', 'turn-1', result);
      expect(await harness.lines(backlogId)).toEqual([
        'Moved.',
        'I did not change fix: fix waits for cap: it stays below it',
      ]);
      const tasks = (await harness.tasks(backlogId)).sort((a, b) => a.position - b.position);
      expect(tasks.map((task) => [task.slug, task.depends])).toEqual([
        ['cap', []],
        ['fix', ['cap']],
      ]);
    }));

  it('marks a repository read only and then written again, one fact of the planner for each change', () =>
    withPlanner(async (harness) => {
      const { backlogId } = await harness.seed();
      await harness.turns.apply(
        'alpha',
        'turn-1',
        turnResult('Marked.', { action: 'setRepositoryAccess', repository: 'web', readOnly: true }),
      );
      expect((await harness.backlogs.findBacklog('alpha'))?.readOnly).toEqual(['web']);
      await harness.turns.apply(
        'alpha',
        'turn-2',
        turnResult('Written again.', { action: 'setRepositoryAccess', repository: 'web', readOnly: false }),
      );
      expect((await harness.backlogs.findBacklog('alpha'))?.readOnly).toEqual([]);
      const facts = (await harness.actionFacts(backlogId)).filter((fact) => fact.action === 'set repository access');
      expect(facts.map((fact) => [fact.repository, fact.access, fact.via, fact.turn])).toEqual([
        ['web', 'read only', 'the planner', 'turn-1'],
        ['web', 'written', 'the planner', 'turn-2'],
      ]);
    }));

  it('refuses a repository outside the backlog with its reason, and stores nothing', () =>
    withPlanner(async (harness) => {
      const { backlogId } = await harness.seed(['web']);
      const result = turnResult('Marked.', { action: 'setRepositoryAccess', repository: 'elsewhere', readOnly: true });
      const [named] = await harness.turns.check('alpha', 'turn-1', result);
      expect(named).toBe(
        'set elsewhere read only: elsewhere is not a repository of this backlog: ask the person in the chat to add it to the backlog',
      );
      await harness.turns.apply('alpha', 'turn-1', result);
      expect((await harness.backlogs.findBacklog('alpha'))?.readOnly).toEqual([]);
      expect(await harness.lines(backlogId)).toEqual(['Marked.', `I did not ${named}`]);
    }));

  it('checks an answer that marks a repository read only and stores nothing of it', () =>
    withPlanner(async (harness) => {
      const { backlogId } = await harness.seed(['web']);
      const result = turnResult('Marked.', { action: 'setRepositoryAccess', repository: 'web', readOnly: true });
      expect(await harness.turns.check('alpha', 'turn-1', result)).toEqual([]);
      expect((await harness.backlogs.findBacklog('alpha'))?.readOnly).toEqual([]);
      expect((await harness.actionFacts(backlogId)).filter((fact) => fact.action === 'set repository access')).toEqual(
        [],
      );
    }));

  it('keeps the access of an answer that marks a repository read only and then adds a task that names only it', () =>
    withPlanner(async (harness) => {
      const { backlogId } = await harness.seed(['web', 'server']);
      const task = {
        id: 'locked',
        title: 'L',
        description: 'D',
        repositories: ['server'],
        milestone: 1,
        files: ['a.ts'],
      };
      await harness.turns.apply(
        'alpha',
        'turn-1',
        turnResult(
          'Planned.',
          { action: 'setRepositoryAccess', repository: 'server', readOnly: true },
          { action: 'addTasks', tasks: [task] },
        ),
      );
      expect((await harness.backlogs.findBacklog('alpha'))?.readOnly).toEqual(['server']);
      expect(await harness.tasks(backlogId)).toEqual([]);
      expect(await harness.lines(backlogId)).toEqual([
        'Planned.',
        'I did not add locked: locked needs a repository that is not read only',
      ]);
    }));

  it('shows read only on the line of a marked repository in the backlog text, and leaves the other line as it is', () =>
    withPlanner(async (harness) => {
      await harness.seed(['web', 'server']);
      await harness.turns.apply(
        'alpha',
        'turn-1',
        turnResult('Marked.', { action: 'setRepositoryAccess', repository: 'server', readOnly: true }),
      );
      const stored = await harness.backlogs.findBacklog('alpha');
      const text = backlogText({
        id: stored?.id as number,
        name: 'alpha',
        repositories: [
          { name: 'web', address: null, commit: 'a1' },
          { name: 'server', address: null, commit: 'b2' },
        ],
        readOnly: stored?.readOnly ?? [],
        mergeMode: 'green',
        paused: false,
      });
      expect(text.split('\n').slice(1, 4)).toEqual([
        'repositories:',
        '- web: no address, main a1',
        '- server: no address, main b2, read only',
      ]);
    }));

  it('drops a refused offer with the usual line and gives the message no offer', () =>
    withPlanner(async (harness) => {
      const { backlogId } = await harness.seed();
      const result = turnResult('Ready.', { action: 'offerRun', task: 'nothing' });
      expect(await harness.turns.check('alpha', 'turn-1', result)).toEqual([
        'offer to run nothing: nothing is not a task of this backlog',
      ]);
      await harness.turns.apply('alpha', 'turn-1', result);
      const { messages } = await harness.chat.lastMessages(backlogId, 10);
      expect(messages.map((message) => [message.kind, message.text, message.offers])).toEqual([
        ['message', 'Ready.', []],
        ['refused', 'I did not offer to run nothing: nothing is not a task of this backlog', []],
      ]);
    }));
});
