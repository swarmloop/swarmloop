import { BACKLOG_EVENTS_SHOWN } from '../../../contract/backlog/backlog';
import { REASON, SKIPPED_NOTE } from '../../../contract/states/run-state';
import { BacklogRepository } from '../../../history/backlog/backlog.repository';
import { DocumentRepository } from '../../../history/documents/document.repository';
import type { RunEntity } from '../../../history/entities';
import { storedState } from '../../../history/run-state';
import { OPEN_ITEM_KINDS, openItems } from '../../../steps/shared/questions/open-items';
import { PassState } from '../scheduling/tick/pass-state';
import { eventViewsOf } from '../view-rows';
import { backlogQueriesOn } from '../queries.spec-helpers';
import { StepEventLog } from '../../../history/documents/step-event.log';
import { turnResult, withPlanner } from './planner-scenarios.spec-helpers';
import { eventFactsOf } from './planner-facts.spec-helpers';
import { RunReasons } from './facts/run-reason';
import { BacklogTurnPrompt } from './turns/turn-prompt';
import { BacklogTurnState, type RepositoryState } from './turns/turn-state';

const task = (id: string, extra: object = {}) => ({
  id,
  title: id,
  description: `Today: nothing.\nDo ${id}.`,
  repositories: ['web'],
  milestone: 1,
  files: [`${id}.ts`],
  ...extra,
});

const mounts = [{ hostPath: '/tmp/turn/web', containerPath: '/work/web', readonly: true }];
const REPOS: RepositoryState[] = [{ name: 'web', address: null, commit: 'abc123' }];

describe('planner scenarios: scripted turn results', () => {
  it('carries the milestone it proposes in the message, and starts nothing before the owner runs it', () =>
    withPlanner(async (harness) => {
      const { backlogId } = await harness.seed();
      await harness.turns.apply(
        'alpha',
        'turn-1',
        turnResult(
          'I propose M2: search. Run it?',
          { action: 'proposeMilestone', title: 'Search', goal: 'Find things' },
          { action: 'addRequirements', milestone: 2, texts: ['A person finds an item'] },
          { action: 'addTasks', tasks: [task('search', { milestone: 2, covers: ['M2.R1'] })] },
        ),
      );
      const { messages } = await harness.chat.lastMessages(backlogId, 10);
      expect(messages.map((message) => [message.text, message.proposes])).toEqual([
        ['I propose M2: search. Run it?', 2],
      ]);
      const milestones = await harness.backlogs.milestones(backlogId);
      expect(milestones.map((milestone) => [milestone.number, milestone.status])).toEqual([
        [1, 'active'],
        [2, 'proposed'],
      ]);
      const [added] = await harness.tasks(backlogId);
      expect([added.slug, added.status, added.runKey]).toEqual(['search', 'waiting', null]);
      expect(harness.sent).toEqual([]);
    }));

  it('answers a run question that the milestone answers with answer', () =>
    withPlanner(async (harness) => {
      const { backlogId, milestoneId } = await harness.seed();
      await harness.task(backlogId, milestoneId, 'going', { runKey: 'going-1', status: 'running' });
      await harness.turns.apply(
        'alpha',
        'turn-1',
        turnResult('', {
          action: 'answerRun',
          run: 'going-1',
          answers: [{ id: 'q1', body: 'Yes: M1.R1 says so' }],
          source: 'planner',
        }),
      );
      expect(harness.sent).toEqual([
        {
          command: {
            type: 'answer',
            run: 'going-1',
            answers: [{ id: 'q1', body: 'Yes: M1.R1 says so' }],
            source: 'planner',
          },
          owner: 'owner',
          key: 'turn-1-action-0',
        },
      ]);
      expect(await harness.lines(backlogId)).toEqual([]);
    }));

  it('answers a technical question with its reason as an info line and records no decision', () =>
    withPlanner(async (harness) => {
      const { backlogId, milestoneId } = await harness.seed();
      await harness.task(backlogId, milestoneId, 'going', { runKey: 'going-1', status: 'running' });
      const reason = 'M1.R2 needs the parser library, so the brief allows it';
      await harness.turns.apply(
        'alpha',
        'turn-1',
        turnResult('', {
          action: 'answerRun',
          run: 'going-1',
          answers: [{ body: 'Add the parser library' }],
          source: 'planner',
          reason,
        }),
      );
      expect(await harness.lines(backlogId)).toEqual([reason]);
      const { messages } = await harness.chat.lastMessages(backlogId, 10);
      expect(messages.map((message) => message.kind)).toEqual(['info']);
      expect(await harness.backlogs.decisions(backlogId)).toEqual([]);
      expect(harness.sent.map(({ command }) => command.type)).toEqual(['answer']);
    }));

  it('turns a question it cannot answer into a chat question and sends nothing, so the run keeps waiting', () =>
    withPlanner(async (harness) => {
      const { backlogId, milestoneId } = await harness.seed();
      await harness.task(backlogId, milestoneId, 'going', { runKey: 'going-1', status: 'running' });
      await harness.turns.apply(
        'alpha',
        'turn-1',
        turnResult('The run asks whether guests may see prices. That is a product decision: what do you want?'),
      );
      expect(await harness.lines(backlogId)).toEqual([
        'The run asks whether guests may see prices. That is a product decision: what do you want?',
      ]);
      expect(harness.sent).toEqual([]);
    }));

  it('closes the requirement of a merged task with evidence, or adds a fix task for what is missing', () =>
    withPlanner(async (harness) => {
      const { backlogId, milestoneId } = await harness.seed();
      await harness.task(backlogId, milestoneId, 'done', { covers: ['M1.R1', 'M1.R2'], status: 'merged' });
      await harness.turns.apply(
        'alpha',
        'turn-1',
        turnResult(
          'M1.R1 is met; M1.R2 is only half done, so I add a fix.',
          { action: 'closeRequirement', id: 'M1.R1', evidence: 'The report lists the route and main has it' },
          { action: 'addTasks', tasks: [task('finish-r2', { covers: ['M1.R2'] })] },
        ),
      );
      const statuses = (await harness.backlogs.requirements(backlogId)).map((requirement) => requirement.status);
      expect(statuses).toEqual(['closed', 'open']);
      const facts = await harness.actionFacts(backlogId);
      expect(facts.find((fact) => fact.action === 'close requirement')).toMatchObject({
        evidence: 'The report lists the route and main has it',
        via: 'the planner',
      });
      expect((await harness.tasks(backlogId)).map((record) => record.slug)).toEqual(['done', 'finish-r2']);
    }));

  it('updates the Today of a task that has not started after a merge, and drops one the merge made unnecessary with its reason', () =>
    withPlanner(async (harness) => {
      const { backlogId, milestoneId } = await harness.seed();
      await harness.task(backlogId, milestoneId, 'moved', { description: 'Today: it is in old/path.ts.' });
      await harness.task(backlogId, milestoneId, 'extra', { description: 'Add the helper.' });
      await harness.turns.apply(
        'alpha',
        'turn-1',
        turnResult(
          'The merge moved old/path.ts to new/path.ts, so I updated moved. extra is unnecessary: the merge added the helper.',
          {
            action: 'changeTask',
            task: 'moved',
            revision: 0,
            description: 'Today: it is in new/path.ts.',
            reason: 'The file moved',
          },
          { action: 'deleteTask', task: 'extra', revision: 0, reason: 'The merged task added the helper' },
        ),
      );
      const records = await harness.tasks(backlogId);
      expect(records.map((record) => [record.slug, record.description])).toEqual([
        ['moved', 'Today: it is in new/path.ts.'],
      ]);
      expect((await harness.lines(backlogId))[0]).toContain('extra is unnecessary');
    }));

  it('gives a red main one fix task, first in the active milestone, and refuses a second while it is open', () =>
    withPlanner(async (harness) => {
      const { backlogId, milestoneId } = await harness.seed();
      await harness.addEvent(backlogId, 'main-red:web:a1', 'main-red', { repository: 'web', head: 'a1' });
      await harness.task(backlogId, milestoneId, 'planned');
      await harness.turns.apply(
        'alpha',
        'turn-1',
        turnResult('Main is red: one fix goes first.', {
          action: 'addTasks',
          tasks: [
            {
              id: 'fix-main',
              title: 'Fix main',
              description: 'Fix it.',
              repositories: ['web'],
              files: ['fix-main.ts'],
              fixesMain: 'web',
            },
          ],
        }),
      );
      const records = await harness.tasks(backlogId);
      expect(records.map((record) => record.slug)).toEqual(['fix-main', 'planned']);
      expect(records[0]).toMatchObject({ milestoneId, fixesMain: 'web' });
      const again = turnResult('', { action: 'addTasks', tasks: [task('fix-main-2', { fixesMain: 'web' })] });
      expect(await harness.turns.check('alpha', 'turn-1', again)).toEqual([
        'add fix-main-2: a task already fixes the red main of web: fix-main-2 waits for it',
      ]);
    }));

  it('gives a flaky check one fix task, and a second finding of the check while that task is open adds no task', () =>
    withPlanner(async (harness) => {
      const { backlogId } = await harness.seed();
      const report = (key: string) => ({ repository: 'web', report: key });
      await harness.addEvent(
        backlogId,
        'checks-report:web:milestone:1',
        'checks-report',
        report('checks-report:web:milestone:1'),
      );
      await harness.turns.apply(
        'alpha',
        'turn-1',
        turnResult('The checks are slow: one tuning task goes first.', {
          action: 'addTasks',
          tasks: [task('tune-web', { tunesChecks: 'web' })],
        }),
      );
      expect((await harness.tasks(backlogId)).map((record) => [record.slug, record.tunesChecks])).toEqual([
        ['tune-web', 'web'],
      ]);

      await harness.addEvent(
        backlogId,
        'checks-report:web:after:tune-web',
        'checks-report',
        report('checks-report:web:after:tune-web'),
      );
      const again = turnResult('', { action: 'addTasks', tasks: [task('tune-web-2', { tunesChecks: 'web' })] });
      expect(await harness.turns.check('alpha', 'turn-2', again)).toEqual([
        'add tune-web-2: a task already tunes the checks of web: tune-web-2 waits for tune-web',
      ]);
      await harness.turns.apply('alpha', 'turn-2', again);
      expect(await harness.tasks(backlogId)).toHaveLength(1);
    }));

  it('refuses a third resume of a run that ended the same way on the same tree, says to stop and report it, and still sends a rebase of it', () =>
    withPlanner(async (harness) => {
      const { backlogId, milestoneId } = await harness.seed();
      await harness.task(backlogId, milestoneId, 'going', { runKey: 'going-1', status: 'running' });
      await harness.run('going-1', { status: 'failed', reason: { code: 'loop-limit', message: 'loop-limit' } });
      const ended = async (n: number) => {
        harness.clock.advance(1000);
        await harness.addEvent(backlogId, `needs-person:going-1:${n}`, 'run-needs-person', {
          runKey: 'going-1',
          endRun: 'going-1',
          endStep: 'implement',
          endCode: 'loop-limit',
          endHeads: 'web=a1',
        });
      };
      const resume = turnResult('Trying again.', { action: 'resume', run: 'going-1' });
      await ended(1);
      await ended(2);
      await harness.turns.apply('alpha', 'turn-1', resume);
      expect(harness.sent.map(({ key }) => key)).toEqual(['turn-1-action-0']);

      await ended(3);
      await harness.turns.apply('alpha', 'turn-2', resume);
      expect(harness.sent).toHaveLength(1);
      expect((await harness.lines(backlogId)).pop()).toBe(
        'I did not resume going-1: going-1 ended the same way a third time on the same tree (implement, loop-limit): stop it, leave its error as it is and report it in the chat',
      );

      await harness.turns.apply(
        'alpha',
        'turn-3',
        turnResult('Rebasing onto main.', { action: 'rebase', run: 'going-1' }),
      );
      expect(harness.sent.map(({ key }) => key)).toEqual(['turn-1-action-0', 'turn-3-action-0']);
    }));

  it('shows the commands the planner sent as plain facts, with no turn key and no stored data', () =>
    withPlanner(async (harness) => {
      const { backlogId, milestoneId } = await harness.seed();
      await harness.task(backlogId, milestoneId, 'going', { runKey: 'going-1', status: 'running' });
      await harness.run('going-1', { status: 'failed', reason: { code: 'loop-limit', message: 'loop-limit' } });
      await harness.turns.apply('alpha', 'turn-1', turnResult('Trying again.', { action: 'resume', run: 'going-1' }));
      const shown = eventViewsOf(await harness.app.get(BacklogRepository).events(backlogId, BACKLOG_EVENTS_SHOWN));
      const resumed = shown.find((event) => event.facts.action === 'resume run');
      expect(resumed?.facts).toEqual({
        action: 'resume run',
        run: 'going-1',
        via: 'the planner',
        who: 'owner',
        at: expect.any(String),
      });
    }));

  it('refuses a repository outside the scope with the ask to the person', () =>
    withPlanner(async (harness) => {
      const { backlogId } = await harness.seed(['web']);
      await harness.turns.apply(
        'alpha',
        'turn-1',
        turnResult('The change needs the docs repository.', {
          action: 'addTasks',
          tasks: [task('docs', { repositories: ['docs'] })],
        }),
      );
      expect(await harness.tasks(backlogId)).toEqual([]);
      expect((await harness.lines(backlogId))[1]).toBe(
        'I did not add docs: docs is not a repository of this backlog: ask the person in the chat to add it to the backlog',
      );
    }));

  it('gives two queued tasks on the same skill text one owner, and the other builds on it', () =>
    withPlanner(async (harness) => {
      const { backlogId, milestoneId } = await harness.seed();
      await harness.task(backlogId, milestoneId, 'skill-a', {
        description: 'Today: skill text.\nDo A.',
        files: ['skill.md'],
      });
      await harness.task(backlogId, milestoneId, 'skill-b', { description: 'Today: skill text.\nDo B.' });
      await harness.turns.apply(
        'alpha',
        'turn-1',
        turnResult('skill-a and skill-b both change the skill text, so skill-a owns it.', {
          action: 'changeTask',
          task: 'skill-b',
          revision: 0,
          description: 'Today: skill-a rewrites the skill text; build on it.\nDo B.',
          depends: ['skill-a'],
        }),
      );
      const records = await harness.tasks(backlogId);
      expect(records.map((record) => [record.slug, record.depends])).toEqual([
        ['skill-a', []],
        ['skill-b', ['skill-a']],
      ]);
      expect(records[1].description).toContain('skill-a rewrites the skill text');
    }));

  it('sends a clash with a running epic to its planner by planChat and never writes into the epic', () =>
    withPlanner(async (harness) => {
      const { backlogId, milestoneId } = await harness.seed();
      await harness.task(backlogId, milestoneId, 'epic', {
        runKey: 'epic-1',
        status: 'running',
        description: 'The epic brief.',
      });
      const turn = turnResult(
        'The queued task renames the step that a subtask of the epic names; I told the epic.',
        { action: 'planChat', run: 'epic-1', message: 'The step was renamed: subtask two must follow the new name.' },
        { action: 'changeTask', task: 'epic', revision: 0, description: 'Rewritten by the backlog planner' },
      );
      await harness.turns.apply('alpha', 'turn-1', turn);
      expect(harness.sent).toEqual([
        {
          command: {
            type: 'planChat',
            run: 'epic-1',
            message: 'The step was renamed: subtask two must follow the new name.',
          },
          owner: 'owner',
          key: 'turn-1-action-0',
        },
      ]);
      expect((await harness.tasks(backlogId))[0].description).toBe('The epic brief.');
    }));

  it('lets a task take a later task rule into its own Do before it starts, and the later task keeps it', () =>
    withPlanner(async (harness) => {
      const { backlogId, milestoneId } = await harness.seed();
      await harness.task(backlogId, milestoneId, 'first', { description: 'Do the first.' });
      await harness.task(backlogId, milestoneId, 'later', { description: 'Do the later.\nRule: close the gap.' });
      await harness.turns.apply(
        'alpha',
        'turn-1',
        turnResult('first leaves a gap that the rule of later closes, so first takes the rule.', {
          action: 'changeTask',
          task: 'first',
          revision: 0,
          description: 'Do the first.\nRule: close the gap.',
        }),
      );
      const records = await harness.tasks(backlogId);
      expect(records.map((record) => record.description)).toEqual([
        'Do the first.\nRule: close the gap.',
        'Do the later.\nRule: close the gap.',
      ]);
    }));

  it('refuses a change of a started task and lets planChat through', () =>
    withPlanner(async (harness) => {
      const { backlogId, milestoneId } = await harness.seed();
      await harness.task(backlogId, milestoneId, 'going', {
        runKey: 'going-1',
        status: 'running',
        description: 'Old.',
      });
      await harness.turns.apply(
        'alpha',
        'turn-1',
        turnResult(
          '',
          { action: 'changeTask', task: 'going', revision: 0, description: 'New.' },
          { action: 'planChat', run: 'going-1', message: 'The brief changed: do New.' },
        ),
      );
      expect((await harness.tasks(backlogId))[0].description).toBe('Old.');
      expect((await harness.lines(backlogId))[0]).toContain('I did not change going: going has started');
      expect(harness.sent.map(({ command }) => command.type)).toEqual(['planChat']);
    }));

  it('names a refused action once in the follow-up and then drops it with a chat line', () =>
    withPlanner(async (harness) => {
      const { backlogId } = await harness.seed();
      const turn = turnResult('Added.', { action: 'moveItem', task: 'nowhere', milestone: 1 });
      expect(await harness.turns.check('alpha', 'turn-1', turn)).toEqual([
        'move nowhere to milestone M1: no task nowhere',
      ]);
      await harness.turns.apply('alpha', 'turn-1', turn);
      expect(await harness.lines(backlogId)).toEqual([
        'Added.',
        'I did not move nowhere to milestone M1: no task nowhere',
      ]);
    }));
  it("skipBacklogTask ends the started task's run as skipped and closes its question", () =>
    withPlanner(async (harness) => {
      const { backlogId } = await harness.seed();
      await harness.task(backlogId, null, 'going', { runKey: 'going-1', status: 'running' });
      await harness.run('going-1', { status: 'waiting' });
      await harness.runs.change('going-1', (row) => {
        row.currentStep = 'research';
      });
      const documents = harness.app.get(DocumentRepository);
      const waiting = (await harness.runs.findRun('going-1')) as RunEntity;
      await documents.putDocument(waiting, 'questions', '- which one?\n');

      await harness.turns.apply(
        'alpha',
        'turn-1',
        turnResult('Skipped.', { action: 'skipBacklogTask', task: 'going' }),
      );

      expect((await harness.tasks(backlogId))[0].status).toBe('skipped');
      expect(storedState((await harness.runs.findRun('going-1')) as RunEntity).state).not.toBe('skipped');
      await harness.taskRun.endSkipped(await PassState.read({ backlogs: harness.backlogs, documents }));

      expect(harness.stops).toEqual(['going-1']);
      const ended = (await harness.runs.findRun('going-1')) as RunEntity;
      expect(storedState(ended)).toMatchObject({
        state: 'done',
        outcome: 'skipped',
        reason: { code: REASON.skipped, message: SKIPPED_NOTE },
      });
      const stored = await documents.latestDocuments([ended.id], [...OPEN_ITEM_KINDS]);
      expect(openItems(ended, stored, []).map((item) => [item.id, item.answer])).toEqual([
        ['which one?', SKIPPED_NOTE],
      ]);
    }));

  it("plans an empty repository's environment task first, then its setup, then the features, each depending on the one before", () =>
    withPlanner(async (harness) => {
      const { backlogId } = await harness.seed();
      await harness.turns.apply(
        'alpha',
        'turn-1',
        turnResult('The repository has no environment: it gets one first, then its setup, then the features.', {
          action: 'addTasks',
          tasks: [
            task('environment', { files: ['.swarmloop.json', '.swarmloop/Dockerfile'] }),
            task('setup', {
              depends: ['environment'],
              files: ['AGENTS.md', 'ARCHITECTURE.md', '.github/workflows/ci.yml'],
            }),
            task('feature', { depends: ['setup'] }),
          ],
        }),
      );
      const records = await harness.tasks(backlogId);
      expect(records.map((record) => [record.slug, record.depends])).toEqual([
        ['environment', []],
        ['setup', ['environment']],
        ['feature', ['setup']],
      ]);
      expect(records.find((record) => record.slug === 'setup')?.files).toContain('ARCHITECTURE.md');
    }));

  it("plans an upgrade's recording task first and makes every later task depend on it", () =>
    withPlanner(async (harness) => {
      const { backlogId } = await harness.seed();
      await harness.turns.apply(
        'alpha',
        'turn-1',
        turnResult('An upgrade first records what the old system does; every later task depends on that record.', {
          action: 'addTasks',
          tasks: [
            task('record-old-behavior', {
              files: ['tests/recorded/orders.e2e.spec.ts', 'tests/recorded/golden/orders.json'],
            }),
            task('migrate-store', { depends: ['record-old-behavior'] }),
            task('migrate-api', { depends: ['record-old-behavior', 'migrate-store'] }),
          ],
        }),
      );
      const records = await harness.tasks(backlogId);
      expect(records.map((record) => [record.slug, record.depends])).toEqual([
        ['record-old-behavior', []],
        ['migrate-store', ['record-old-behavior']],
        ['migrate-api', ['record-old-behavior', 'migrate-store']],
      ]);
    }));

  it('ends the decisions a replacement and an accepted milestone take the place of, and lists them as ended in the next turn', () =>
    withPlanner(async (harness) => {
      const { backlogId } = await harness.seed();
      await harness.turns.apply(
        'alpha',
        'turn-1',
        turnResult(
          '',
          { action: 'recordDecision', text: 'Search uses the index', milestone: 1 },
          { action: 'recordDecision', text: 'Results are paged', milestone: 1 },
        ),
      );
      const ids = (await harness.backlogs.decisions(backlogId)).map((decision) => decision.id);
      expect(ids).toHaveLength(2);
      const [first, second] = ids as [number, number];
      const state = new BacklogTurnState(
        harness.backlogs,
        harness.chat,
        harness.runs,
        harness.app.get(DocumentRepository),
        eventFactsOf(harness.app, {} as never),
        new RunReasons(harness.app.get(StepEventLog)),
        harness.config,
      );
      const prompt = new BacklogTurnPrompt(state, harness.config);
      const seen = await prompt.build('alpha', 'brief-1', mounts, REPOS, null);
      await harness.chat.saveTurn({
        backlogId,
        turnKey: 'brief-1',
        status: 'done',
        reason: '',
        nextTryAt: null,
        createdAt: harness.clock.iso(),
        seenState: seen.seen,
      });

      await harness.turns.apply(
        'alpha',
        'turn-2',
        turnResult('', { action: 'recordDecision', text: 'Results are paged by 50', replaces: [first] }),
      );
      for (const requirement of await harness.backlogs.requirements(backlogId)) {
        await harness.backlogs.saveRequirement({ ...requirement, status: 'closed' });
      }
      await harness.turns.apply('alpha', 'turn-3', turnResult('', { action: 'acceptMilestone', milestone: 1 }));

      const next = await prompt.build('alpha', 'brief-2', mounts, REPOS, null);
      expect(next.prompt).toContain('Ended decisions:');
      expect(next.prompt).toContain(`- #${first}: replaced by a newer decision`);
      expect(next.prompt).toContain(`- #${second}: milestone accepted`);
      const page = await backlogQueriesOn(harness.app, harness.clock).decisions('alpha');
      expect(page.map((decision) => decision.text)).toEqual(['Results are paged by 50']);
    }));
});
