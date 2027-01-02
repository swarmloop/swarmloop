import type { BacklogTurnAction } from '../../../agent-result/definitions/backlog-turn';
import type { JudgedAction } from './rules';
import { DocumentRepository } from '../../../history/documents/document.repository';
import { withPlanner } from './planner-scenarios.spec-helpers';

type Harness = Parameters<Parameters<typeof withPlanner>[0]>[0];

const task = { id: 'fix', title: 'Fix', description: 'D', repositories: ['web'] };

/** What the rules say about an action of the backlog `alpha`: its refusal, or null when it goes on. */
async function refusal(harness: Harness, action: JudgedAction, turn = 'turn-1'): Promise<string | null> {
  const backlog = await harness.backlogs.findBacklog('alpha');
  const judged = await harness.rules.judge(harness.backlogs, backlog as NonNullable<typeof backlog>, action, turn);
  return 'refusal' in judged ? judged.refusal : null;
}

describe('PlannerRules', () => {
  it("refuses a relay of the person's words that names no person message of the turn, and takes the planner's own decision", () =>
    withPlanner(async (harness) => {
      const { backlogId } = await harness.seed();
      await harness.task(backlogId, null, 'going', { runKey: 'going-1', status: 'running' });
      const before = await harness.chat.addPersonMessage(backlogId, 'earlier words', 'message:before', []);
      await harness.chat.takeInto(backlogId, 'turn-0');
      const now = await harness.chat.addPersonMessage(backlogId, 'use the queue', 'message:now', []);
      await harness.chat.takeInto(backlogId, 'turn-1');
      const answer = { action: 'answerRun', run: 'going-1', answers: [{ body: 'use the queue' }] } as const;

      expect(await refusal(harness, { ...answer, source: 'person' })).toContain('names the person');
      expect(await refusal(harness, { ...answer, source: 'person', personMessage: before?.id })).toContain(
        'names the person',
      );
      expect(await refusal(harness, { ...answer, source: 'person', personMessage: 9999 })).toContain(
        'names the person',
      );
      expect(await refusal(harness, { ...answer, source: 'person', personMessage: now?.id })).toBeNull();
      expect(await refusal(harness, { ...answer, source: 'planner' })).toBeNull();
    }));

  it('refuses what only the owner does', () =>
    withPlanner(async (harness) => {
      await harness.seed();
      for (const name of ['runMilestone', 'runBacklog', 'runTask', 'addRepository', 'mergeTask']) {
        expect(await refusal(harness, { action: name })).toContain('only the owner');
      }
      expect(await refusal(harness, { action: 'pause' })).toBeNull();
    }));

  it('refuses a task that names a repository outside the backlog and tells the planner to ask the person', () =>
    withPlanner(async (harness) => {
      await harness.seed(['web']);
      const outside = { action: 'addTasks', tasks: [{ ...task, repositories: ['elsewhere'] }] } as const;
      expect(await refusal(harness, outside)).toBe(
        'elsewhere is not a repository of this backlog: ask the person in the chat to add it to the backlog',
      );
      expect(await refusal(harness, { action: 'addTasks', tasks: [task] })).toBeNull();
    }));

  it('refuses a change of a started task and allows one that has not started', () =>
    withPlanner(async (harness) => {
      const { backlogId } = await harness.seed();
      await harness.task(backlogId, null, 'going', { runKey: 'going-1', status: 'running' });
      await harness.task(backlogId, null, 'later');
      for (const action of [
        { action: 'changeTask', task: 'going', revision: 0, description: 'new' },
        { action: 'deleteTask', task: 'going', revision: 0 },
        { action: 'moveItem', task: 'going', milestone: 1 },
      ] as BacklogTurnAction[]) {
        expect(await refusal(harness, action)).toContain('has started: skipBacklogTask skips it');
      }
      expect(await refusal(harness, { action: 'skipBacklogTask', task: 'going' })).toBeNull();
      expect(
        await refusal(harness, { action: 'changeTask', task: 'later', revision: 0, description: 'new' }),
      ).toBeNull();
    }));

  it('refuses a delete of an active milestone and of one with a started task, and allows a proposed one', () =>
    withPlanner(async (harness) => {
      const { backlogId } = await harness.seed();
      const second = await harness.backlogs.saveMilestone({
        backlogId,
        number: 2,
        title: 'Second',
        goal: '',
        status: 'proposed',
        createdAt: harness.clock.iso(),
      });
      await harness.task(backlogId, second.id as number, 'going', { runKey: 'going-1', status: 'running' });
      await harness.task(backlogId, second.id as number, 'later');

      expect(await refusal(harness, { action: 'deleteMilestone', milestone: 1 })).toBe(
        'M1 is active: only a proposed or a queued milestone can be deleted',
      );
      expect(await refusal(harness, { action: 'deleteMilestone', milestone: 2 })).toBe(
        'M2 cannot be deleted: going has started',
      );
      expect(await refusal(harness, { action: 'deleteMilestone', milestone: 7 })).toBe('no milestone M7');
      await harness.backlogs.deleteTask((await harness.tasks(backlogId)).find((t) => t.slug === 'going')!.id as number);
      expect(await refusal(harness, { action: 'deleteMilestone', milestone: 2 })).toBeNull();
    }));

  it('allows a started task a dependency added alone, and refuses it any other change', () =>
    withPlanner(async (harness) => {
      const { backlogId } = await harness.seed();
      await harness.task(backlogId, null, 'going', { runKey: 'going-1', status: 'running' });
      await harness.task(backlogId, null, 'later');
      expect(
        await refusal(harness, { action: 'changeTask', task: 'going', revision: 0, depends: ['later'] }),
      ).toBeNull();
      expect(
        await refusal(harness, {
          action: 'changeTask',
          task: 'going',
          revision: 0,
          depends: ['later'],
          description: 'new',
        }),
      ).toContain('changeTask with depends alone adds or removes a dependency of it');
    }));

  it('allows a started task a dependency taken off, and keeps the other', () =>
    withPlanner(async (harness) => {
      const { backlogId } = await harness.seed();
      await harness.task(backlogId, null, 'going', { runKey: 'going-1', status: 'running', depends: ['a', 'b'] });
      expect(await refusal(harness, { action: 'changeTask', task: 'going', revision: 0, depends: ['b'] })).toBeNull();
    }));

  it('refuses a command to a run that is not one of the backlog', () =>
    withPlanner(async (harness) => {
      const { backlogId } = await harness.seed();
      await harness.task(backlogId, null, 'going', { runKey: 'going-1', status: 'running' });
      expect(await refusal(harness, { action: 'stop', run: 'other-1' })).toBe('other-1 is not a run of this backlog');
      expect(await refusal(harness, { action: 'stop', run: 'going-1' })).toBeNull();
    }));

  it('accepts every run command for a run below a task run, and refuses a run outside the backlog', () =>
    withPlanner(async (harness) => {
      const { backlogId } = await harness.seed();
      await harness.task(backlogId, null, 'going', { runKey: 'going-1', status: 'running' });
      await harness.run('going-1', { status: 'waiting' });
      const parent = await harness.runs.findRun('going-1');
      await harness.runs.openSubtask('going-1-a', (parent as NonNullable<typeof parent>).id, 'a');
      const answers = [{ body: 'yes' }];
      expect(await refusal(harness, { action: 'answerRun', run: 'going-1-a', answers })).toBeNull();
      expect(await refusal(harness, { action: 'passQuestion', run: 'going-1-a', reason: 'Yours.' })).toBeNull();
      const below = 'going-1-a';
      expect(await refusal(harness, { action: 'planChat', run: below, message: 'hi' })).toBeNull();
      expect(await refusal(harness, { action: 'resume', run: below })).toBeNull();
      expect(
        await refusal(harness, { action: 'replay', run: below, step: 'implement', instruction: 'Go.' }),
      ).toBeNull();
      expect(await refusal(harness, { action: 'rebase', run: below })).toBeNull();
      expect(await refusal(harness, { action: 'skipTask', run: below, task: 'a' })).toBeNull();
      expect(await refusal(harness, { action: 'stop', run: below })).toBeNull();
      expect(await refusal(harness, { action: 'answerRun', run: 'other-1', answers })).toBe(
        'other-1 is not a run of this backlog',
      );
    }));

  it("refuses the planner's own answer to a part, before and after its question went up, and takes the person's relay", () =>
    withPlanner(async (harness) => {
      const { backlogId } = await harness.seed();
      await harness.task(backlogId, null, 'going', { runKey: 'going-1', status: 'running' });
      await harness.run('going-1', { status: 'waiting' });
      const parent = (await harness.runs.findRun('going-1')) as NonNullable<
        Awaited<ReturnType<typeof harness.runs.findRun>>
      >;
      const part = await harness.runs.openSubtask('going-1-a', parent.id, 'a');
      await harness.app.get(DocumentRepository).putDocument(part, 'questions', '- Which queue?\n');
      await harness.chat.addPersonMessage(backlogId, 'use the queue', 'message:now', []);
      await harness.chat.takeInto(backlogId, 'turn-1');
      const id = (await harness.chat.itemsOfTurn('turn-1')).messages[0]?.id;
      const answers = [{ body: 'memory' }];
      const own = { action: 'answerRun', run: 'going-1-a', answers, source: 'planner' } as const;

      expect(await refusal(harness, own)).toContain("its epic's planner holds it");
      await harness.app
        .get(DocumentRepository)
        .putDocument(parent, 'subtask_questions', JSON.stringify([{ question: 'Which queue?', line: 'Up.' }]));
      expect(await refusal(harness, own)).toContain('planChat');
      expect(await refusal(harness, { ...own, source: 'person', personMessage: id })).toBeNull();
      expect(await refusal(harness, { ...own, run: 'going-1' })).toBeNull();
    }));

  it('refuses a resume and a replay of a run that ended the same way a third time on the same tree, never a rebase, and not on a new head', () =>
    withPlanner(async (harness) => {
      const { backlogId } = await harness.seed();
      await harness.task(backlogId, null, 'going', { runKey: 'going-1', status: 'running' });
      let count = 0;
      const ended = async (runKey: string, endRun: string, endHeads: string) => {
        count += 1;
        harness.clock.advance(1000);
        await harness.addEvent(backlogId, `needs-person:${runKey}:${count}`, 'run-needs-person', {
          runKey,
          endRun,
          endStep: 'implement',
          endCode: '',
          endHeads,
        });
      };
      const actions: JudgedAction[] = [
        { action: 'resume', run: 'going-1' },
        { action: 'replay', run: 'going-1', step: 'implement', instruction: 'Go.' },
      ];
      await ended('going-1', 'going-1', 'web=a1');
      await ended('going-1', 'going-1', 'web=a1');
      for (const action of actions) expect(await refusal(harness, action)).toBeNull();
      await ended('going-1', 'going-1', 'web=a1');
      for (const action of actions) {
        expect(await refusal(harness, action)).toBe(
          'going-1 ended the same way a third time on the same tree (implement, no reason code): stop it, leave its error as it is and report it in the chat',
        );
      }
      expect(await refusal(harness, { action: 'rebase', run: 'going-1' })).toBeNull();
      expect(await refusal(harness, { action: 'stop', run: 'going-1' })).toBeNull();
      await ended('going-1', 'going-1', 'web=b2');
      for (const action of actions) expect(await refusal(harness, action)).toBeNull();
    }));

  it('refuses a resume of an epic whose part ended the same way a third time on the same tree', () =>
    withPlanner(async (harness) => {
      const { backlogId } = await harness.seed();
      await harness.task(backlogId, null, 'going', { runKey: 'going-1', status: 'running' });
      for (const n of [1, 2, 3]) {
        harness.clock.advance(1000);
        await harness.addEvent(backlogId, `needs-person:going-1:${n}`, 'run-needs-person', {
          runKey: 'going-1',
          endRun: 'going-1-a',
          endStep: 'checks',
          endCode: 'CHECKS_FAILED',
          endHeads: 'web=a1',
        });
      }
      expect(await refusal(harness, { action: 'resume', run: 'going-1' })).toContain(
        'ended the same way a third time on the same tree (checks, CHECKS_FAILED)',
      );
    }));

  it('refuses a second open fix of a repository', () =>
    withPlanner(async (harness) => {
      const { backlogId, milestoneId } = await harness.seed();
      const fix = { action: 'addTasks', tasks: [{ ...task, id: 'again', fixesMain: 'web' }] } as const;
      expect(await refusal(harness, fix)).toBeNull();
      await harness.task(backlogId, milestoneId, 'fix-one', { fixesMain: 'web' });
      expect(await refusal(harness, fix)).toContain('a task already fixes the red main of web');
      expect(
        await refusal(harness, {
          action: 'addTasks',
          tasks: [{ ...task, id: 'srv', repositories: ['server'], fixesMain: 'server' }],
        }),
      ).toBeNull();

      await harness.backlogs.saveTask({ ...(await harness.tasks(backlogId))[0], status: 'merged' });
      await harness.task(backlogId, milestoneId, 'fix-two', { fixesMain: 'web', status: 'merged' });
      await harness.addEvent(backlogId, 'main-red:web:abc', 'main-red', { repository: 'web', head: 'abc' });
      expect(await refusal(harness, fix)).toBeNull();
    }));

  it('refuses a second fix task of the same flaky check while one is open or planned, and allows one after it merged or for another check', () =>
    withPlanner(async (harness) => {
      const { backlogId, milestoneId } = await harness.seed();
      const fix = { action: 'addTasks', tasks: [{ ...task, id: 'again', tunesChecks: 'web' }] } as const;
      expect(await refusal(harness, fix)).toBeNull();
      await harness.task(backlogId, milestoneId, 'tune-one', { tunesChecks: 'web' });
      expect(await refusal(harness, fix)).toContain('a task already tunes the checks of web');
      expect(
        await refusal(harness, {
          action: 'addTasks',
          tasks: [{ ...task, id: 'other', repositories: ['server'], tunesChecks: 'server' }],
        }),
      ).toBeNull();
      expect(
        await refusal(harness, {
          action: 'addTasks',
          tasks: [
            { ...task, id: 'one', repositories: ['server'], tunesChecks: 'server' },
            { ...task, id: 'two', repositories: ['server'], tunesChecks: 'server' },
          ],
        }),
      ).toContain('a task already tunes the checks of server: two waits for one');

      await harness.backlogs.saveTask({ ...(await harness.tasks(backlogId))[0], status: 'merged' });
      expect(await refusal(harness, fix)).toBeNull();
    }));

  it('puts a fix without a milestone in the active milestone, and refuses it when none is active', () =>
    withPlanner(async (harness) => {
      await harness.seed();
      const backlog = (await harness.backlogs.findBacklog('alpha')) as NonNullable<
        Awaited<ReturnType<typeof harness.backlogs.findBacklog>>
      >;
      const judged = await harness.rules.judge(
        harness.backlogs,
        backlog,
        {
          action: 'addTasks',
          tasks: [{ ...task, fixesMain: 'web' }],
        },
        'turn-1',
      );
      expect(judged).toMatchObject({ action: { tasks: [{ id: 'fix', milestone: 1 }] } });

      const flaky = await harness.rules.judge(
        harness.backlogs,
        backlog,
        { action: 'addTasks', tasks: [{ ...task, tunesChecks: 'web' }] },
        'turn-1',
      );
      expect(flaky).toMatchObject({ action: { tasks: [{ id: 'fix', milestone: 1 }] } });
      const plain = await harness.rules.judge(
        harness.backlogs,
        backlog,
        { action: 'addTasks', tasks: [task] },
        'turn-1',
      );
      expect(plain).toEqual({ action: { action: 'addTasks', tasks: [task] } });

      const [milestone] = await harness.backlogs.milestones(backlog.id as number);
      await harness.backlogs.saveMilestone({ ...milestone, status: 'accepted' });
      expect(await refusal(harness, { action: 'addTasks', tasks: [{ ...task, fixesMain: 'web' }] })).toContain(
        'no milestone is active',
      );
      expect(await refusal(harness, { action: 'addTasks', tasks: [{ ...task, tunesChecks: 'web' }] })).toContain(
        'the checks and CI of web, but no milestone is active',
      );
      expect(await refusal(harness, { action: 'addTasks', tasks: [task] })).toBeNull();
    }));
  it('passes an offer of a proposed milestone and of an idle task', () =>
    withPlanner(async (harness) => {
      const { backlogId } = await harness.seed();
      await harness.backlogs.saveMilestone({
        backlogId,
        number: 2,
        title: 'Next',
        goal: 'G',
        status: 'proposed',
        createdAt: '2026-01-01T00:00:00.000Z',
      });
      await harness.task(backlogId, null, 'idle');
      expect(await refusal(harness, { action: 'offerRun', milestone: 2 })).toBeNull();
      expect(await refusal(harness, { action: 'offerRun', task: 'idle' })).toBeNull();
    }));

  it('refuses an offer that names neither or both, or a start the owner could not take now', () =>
    withPlanner(async (harness) => {
      const { backlogId, milestoneId } = await harness.seed();
      await harness.task(backlogId, null, 'going', { runKey: 'going-1', status: 'running' });
      await harness.task(backlogId, null, 'dropped', { status: 'skipped' });
      await harness.task(backlogId, milestoneId, 'inside');
      expect(await refusal(harness, { action: 'offerRun' })).toContain('a milestone or a task');
      expect(await refusal(harness, { action: 'offerRun', milestone: 1, task: 'inside' })).toContain(
        'a milestone or a task',
      );
      expect(await refusal(harness, { action: 'offerRun', milestone: 1 })).toBe('M1 is not a proposed milestone');
      expect(await refusal(harness, { action: 'offerRun', milestone: 9 })).toBe('M9 is not a proposed milestone');
      expect(await refusal(harness, { action: 'offerRun', task: 'nothing' })).toBe(
        'nothing is not a task of this backlog',
      );
      expect(await refusal(harness, { action: 'offerRun', task: 'going' })).toBe('going has started');
      expect(await refusal(harness, { action: 'offerRun', task: 'dropped' })).toBe('dropped is skipped');
    }));

  it('passes an offer of an idle task inside the active milestone', () =>
    withPlanner(async (harness) => {
      const { backlogId, milestoneId } = await harness.seed();
      await harness.task(backlogId, milestoneId, 'inside');
      expect(await refusal(harness, { action: 'offerRun', task: 'inside' })).toBeNull();
    }));

  describe('a question that asks for the OK of a picture', () => {
    const QUESTION = 'Do you approve the picture of home?';
    const pass = { action: 'passQuestion', run: 'going-1', reason: 'Yours.' } as const;
    const answer = { action: 'answerRun', run: 'going-1', answers: [{ body: 'OK' }] } as const;

    /** A task whose run waits on one question the backlog planner holds, of the approval given or of none. */
    async function holding(harness: Harness, approval?: 'person' | 'planner') {
      const { backlogId } = await harness.seed();
      await harness.task(backlogId, null, 'going', { runKey: 'going-1', status: 'running' });
      await harness.run('going-1', { status: 'waiting', currentStep: 'plan', facts: { asksPlanner: true } });
      const run = (await harness.runs.findRun('going-1')) as NonNullable<
        Awaited<ReturnType<typeof harness.runs.findRun>>
      >;
      const documents = harness.app.get(DocumentRepository);
      await documents.putDocument(run, 'questions', `- ${QUESTION}\n`);
      const parts = { decide: QUESTION, sides: [], full: '', askedAt: harness.clock.iso(), approval };
      await documents.putDocument(run, 'question_parts', JSON.stringify([{ question: QUESTION, parts }]));
      return { run, documents };
    }

    it('never lets the planner pass on a question it approves, and lets it answer', () =>
      withPlanner(async (harness) => {
        await holding(harness, 'planner');
        expect(await refusal(harness, pass)).toContain('approve a picture');
        expect(await refusal(harness, { ...pass, question: QUESTION })).toContain('approve a picture');
        expect(await refusal(harness, answer)).toBeNull();
      }));

    it('refuses an answer to a question the person approves until it was passed on', () =>
      withPlanner(async (harness) => {
        const { run, documents } = await holding(harness, 'person');
        expect(await refusal(harness, pass)).toBeNull();
        expect(await refusal(harness, answer)).toContain('approve a picture: pass it on');
        expect(await refusal(harness, { ...answer, answers: [{ id: QUESTION, body: 'OK' }] })).toContain(
          'approve a picture: pass it on',
        );

        const passed = [{ question: QUESTION, line: 'Please look.', at: harness.clock.iso() }];
        await documents.putDocument(run, 'passed_on', JSON.stringify(passed));
        expect(await refusal(harness, answer)).toBeNull();
      }));

    it('judges a question with no approver as before', () =>
      withPlanner(async (harness) => {
        await holding(harness);
        expect(await refusal(harness, pass)).toBeNull();
        expect(await refusal(harness, answer)).toBeNull();
      }));
  });
});
