import { join } from 'path';
import { DataSource } from 'typeorm';
import { meterDatabase } from '../../api/database-meter.spec-helpers';
import { ENVIRONMENT_BUILD } from '../../contract/states/environment-build';
import { DocumentRepository } from '../../history/documents/document.repository';
import { PlanChatStore } from '../../history/backlog/plan-chat.store';
import type { RunEntity } from '../../history/entities';
import { BacklogRepository } from '../../history/backlog/backlog.repository';
import { CheckoutRepository } from '../../history/accounts/checkout.repository';
import { RunRepository } from '../../history/runs/run.repository';
import { repositoryVisit } from '../../history/repository.spec-helpers';
import { storedState } from '../../history/run-state';
import { VisitRepository } from '../../history/visits/visit.repository';
import { stoppedReason } from '../commands/stop-close';
import { copyMainWithOrigin, git } from '../../testing/git-fixture';
import { ARTIFACTS } from '../../steps/contract/artifacts';
import { askedQuestion } from '../../steps/implement/split/questions';
import { readStoredQuestions } from '../../steps/shared/questions/question-parts';
import type { PlanConversation } from '../../steps/shared/planning/plan-conversation';
import { PlannerChain } from '../planner/chain';
import { releaseAsked } from '../planner/escalation';
import { QuestionHolds } from '../../steps/shared/questions/question-holds';
import { SubtaskPlannerAnswer } from '../subtasks/planner-answer';
import { events, withHarness, type Harness } from './events.spec-helpers';

/** Seeds the run `key` in the state `change` with a work tree that clones the main of `web`; returns the head the clone has. */
async function seedEnded(h: Harness, key: string, change: Parameters<Harness['moveRun']>[1]) {
  await h.seedDoneRun(key, []);
  await h.moveRun(key, change);
  const { clone } = copyMainWithOrigin(join(h.db.root, 'worktrees', key), 'web');
  return `web=${git(clone, ['rev-parse', 'HEAD'])}`;
}

/** A finished visit of `step` whose error document is `body`, the text the failed step's window shows. */
async function errorOf(h: Harness, key: string, step: string, body: string) {
  const run = (await h.runs.findRun(key)) as NonNullable<Awaited<ReturnType<typeof h.runs.findRun>>>;
  const document = { kind: 'error', fileName: 'error.md', body };
  await h.db.app.get(VisitRepository).finishVisit(run, { ...repositoryVisit(), step, document });
}

const waitingRun = { status: 'waiting', reason: { code: 'GIT_AUTH', message: 'the git login was refused' } };

describe('BacklogEvents', () => {
  it('makes no host call and writes nothing without a backlog', () =>
    withHarness(async (h) => {
      h.setMain('web');
      h.fake.calls.length = 0;
      await h.tick();
      expect(h.fake.calls).toEqual([]);
    }));

  it('writes run-needs-person once, naming the run key and the tasks it holds back', () =>
    withHarness(async (h) => {
      h.setMain('web');
      const id = (await h.seedBacklog('one')).id as number;
      await h.seedTask(id, 'a', { runKey: 'a-1' });
      await h.seedTask(id, 'b', { depends: ['a'] });
      await h.seedTask(id, 'c', { depends: ['b'] });
      await h.seedTask(id, 'd');
      await h.seedDoneRun('a-1', []);
      await h.moveRun('a-1', waitingRun);

      await h.tick();
      await h.tick();

      expect(await events(h, id, 'run-needs-person')).toMatchObject([
        { facts: { slug: 'a', runKey: 'a-1', state: 'waiting', reason: 'the git login was refused', holds: 'b, c' } },
      ]);
    }));

  it('writes run-asks-planner once for each open question of a run the planner holds, with its id', () =>
    withHarness(async (h) => {
      h.setMain('web');
      const id = (await h.seedBacklog('one')).id as number;
      await h.seedTask(id, 'a', { runKey: 'a-1' });
      await h.seedDoneRun('a-1', []);
      await h.moveRun('a-1', { status: 'waiting', currentStep: 'research' });
      const run = (await h.runs.findRun('a-1')) as NonNullable<Awaited<ReturnType<typeof h.runs.findRun>>>;
      await h.db.app.get(DocumentRepository).putDocument(run, 'questions', '- Which store?\n- Which queue?\n');

      await h.tick();
      await h.tick();

      const asked = await events(h, id, 'run-asks-planner');
      expect(asked.map((event) => event.facts).sort((a, b) => a.questionId.localeCompare(b.questionId))).toEqual([
        { slug: 'a', runKey: 'a-1', questionId: 'Which queue?', question: 'Which queue?' },
        { slug: 'a', runKey: 'a-1', questionId: 'Which store?', question: 'Which store?' },
      ]);
    }));

  it('writes no run-asks-planner for a question the planner passed on', () =>
    withHarness(async (h) => {
      h.setMain('web');
      const id = (await h.seedBacklog('one')).id as number;
      await h.seedTask(id, 'a', { runKey: 'a-1' });
      await h.seedDoneRun('a-1', []);
      await h.moveRun('a-1', { status: 'waiting', currentStep: 'research' });
      const run = (await h.runs.findRun('a-1')) as NonNullable<Awaited<ReturnType<typeof h.runs.findRun>>>;
      const documents = h.db.app.get(DocumentRepository);
      await documents.putDocument(run, 'questions', '- Which store?\n');
      await documents.putDocument(
        run,
        'passed_on',
        JSON.stringify([{ question: 'Which store?', line: 'Yours.', at: 'now' }]),
      );

      await h.tick();

      expect(await events(h, id, 'run-asks-planner')).toEqual([]);
    }));

  it('writes one run-asks-planner per held question of waiting runs and parts, and the same statements for one run as for three, with none to look a told key up', () =>
    withHarness(async (h) => {
      h.setMain('web');
      const id = (await h.seedBacklog('one')).id as number;
      const meter = meterDatabase(h.db.app.get(DataSource));
      const documents = h.db.app.get(DocumentRepository);
      const asking = async (slug: string, parent?: string) => {
        const key = `${slug}-1`;
        if (parent) await h.seedPart(parent, key, { status: 'waiting', currentStep: 'research' });
        else {
          await h.seedTask(id, slug, { runKey: key });
          await h.seedDoneRun(key, []);
          await h.moveRun(key, { status: 'waiting', currentStep: 'research' });
        }
        await documents.putDocument((await h.runs.findRun(key)) as RunEntity, 'questions', `- Which ${slug}?\n`);
      };
      await asking('a');
      await h.tick();
      await h.tick();
      const one = await meter.measure(() => h.tick());

      await asking('b');
      await asking('c', 'a-1');
      await h.tick();
      await h.tick();
      const three = await meter.measure(() => h.tick());

      const asked = await events(h, id, 'run-asks-planner');
      expect(asked.map((event) => event.facts.questionId).sort()).toEqual(['Which a?', 'Which b?', 'Which c?']);
      expect(three.statements).toBe(one.statements);
      expect(three.sources.filter((source) => source.includes('"backlog_events"') && source.includes('COUNT'))).toEqual(
        [],
      );
    }));

  it('writes run-needs-person once for a blocked run', () =>
    withHarness(async (h) => {
      h.setMain('web');
      const id = (await h.seedBacklog('one')).id as number;
      await h.seedTask(id, 'a', { runKey: 'a-1' });
      await h.seedDoneRun('a-1', []);
      await h.moveRun('a-1', {
        status: 'waiting',
        reason: { code: 'GIT_RULES', message: 'the branch name was refused' },
      });

      await h.tick();
      await h.tick();

      expect(await events(h, id, 'run-needs-person')).toMatchObject([
        { facts: { slug: 'a', runKey: 'a-1', state: 'waiting', reason: 'the branch name was refused' } },
      ]);
    }));

  it("sends run-needs-person once each for a task's failed run and its held run, with the end of the failed run", () =>
    withHarness(async (h) => {
      h.setMain('web');
      const id = (await h.seedBacklog('one')).id as number;
      await h.seedTask(id, 'a', { runKey: 'a-1' });
      await h.seedTask(id, 'b', { runKey: 'b-1' });
      await seedEnded(h, 'a-1', {
        status: 'failed',
        currentStep: 'implement',
        reason: { code: 'GIT_RULES', message: 'the step broke' },
      });
      await errorOf(h, 'a-1', 'implement', 'the build broke');
      await h.seedDoneRun('b-1', []);
      await h.moveRun('b-1', {
        status: 'waiting',
        currentStep: 'plan',
        reason: { code: 'GIT_RULES', message: 'refused' },
      });

      await h.tick();
      await h.tick();

      expect(await events(h, id, 'run-needs-person')).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            facts: expect.objectContaining({
              slug: 'a',
              state: 'failed',
              endRun: 'a-1',
              endStep: 'implement',
              endCode: 'GIT_RULES',
              endReason: 'the step broke',
              endLog: 'the build broke',
            }),
          }),
          expect.objectContaining({ facts: expect.objectContaining({ slug: 'b', state: 'waiting', endRun: 'b-1' }) }),
        ]),
      );
      expect(await events(h, id, 'run-needs-person')).toHaveLength(2);
    }));

  it('writes a run-needs-person for each end a run reaches before any visit, and one for an end read twice', () =>
    withHarness(async (h) => {
      h.setMain('web');
      const id = (await h.seedBacklog('one')).id as number;
      await h.seedTask(id, 'a', { runKey: 'a-1' });
      const reason = { code: 'GIT_RULES', message: 'the step broke' };
      await seedEnded(h, 'a-1', { status: 'failed', currentStep: 'implement', reason });
      await h.tick();
      await h.tick();
      expect(await events(h, id, 'run-needs-person')).toHaveLength(1);

      await h.moveRun('a-1', { status: 'running', currentStep: 'implement' });
      h.db.clock.advance(1_000);
      await h.moveRun('a-1', { status: 'failed', currentStep: 'implement', reason });
      await h.tick();

      const told = await events(h, id, 'run-needs-person');
      expect(told).toHaveLength(2);
      expect(told.map((event) => event.facts)).toEqual([
        expect.objectContaining({ endRun: 'a-1', endStep: 'implement', endCode: 'GIT_RULES' }),
        expect.objectContaining({ endRun: 'a-1', endStep: 'implement', endCode: 'GIT_RULES' }),
      ]);
    }));

  it('writes a run-needs-person for each Stop of a task run, with a visit between the Stops', () =>
    withHarness(async (h) => {
      h.setMain('web');
      const id = (await h.seedBacklog('one')).id as number;
      await h.seedTask(id, 'a', { runKey: 'a-1' });
      await h.seedDoneRun('a-1', []);
      await h.moveRun('a-1', { status: 'stopped', currentStep: 'implement', reason: stoppedReason('octocat') });
      await h.tick();
      await h.tick();
      expect(await events(h, id, 'run-needs-person')).toHaveLength(1);

      const run = (await h.runs.findRun('a-1')) as NonNullable<Awaited<ReturnType<typeof h.runs.findRun>>>;
      await h.db.app.get(VisitRepository).finishVisit(run, { ...repositoryVisit(), step: 'implement' });
      await h.moveRun('a-1', { status: 'running', currentStep: 'implement' });
      h.db.clock.advance(1_000);
      await h.moveRun('a-1', { status: 'stopped', currentStep: 'implement', reason: stoppedReason('octocat') });
      await h.tick();

      expect(await events(h, id, 'run-needs-person')).toHaveLength(2);
    }));

  it('sends no run-needs-person for an epic that is blocked only by its parts', () =>
    withHarness(async (h) => {
      h.setMain('web');
      const id = (await h.seedBacklog('one')).id as number;
      await h.seedTask(id, 'a', { runKey: 'a-1' });
      await h.seedDoneRun('a-1', []);
      await h.moveRun('a-1', {
        status: 'waiting',
        currentStep: 'implement',
        reason: { code: 'SUBTASK_BLOCKED', message: 'a part is blocked' },
      });

      await h.tick();
      await h.tick();

      expect(await events(h, id, 'run-needs-person')).toEqual([]);
    }));

  it("sends no run-needs-person for a held part, and holds its stop once in its epic's chat", () =>
    withHarness(async (h) => {
      h.setMain('web');
      const id = (await h.seedBacklog('one')).id as number;
      await h.seedTask(id, 'a', { runKey: 'a-1' });
      await h.seedDoneRun('a-1', []);
      await h.moveRun('a-1', {
        status: 'waiting',
        currentStep: 'implement',
        reason: { code: 'SUBTASK_BLOCKED', message: 'a part is blocked' },
      });
      await h.seedPart('a-1', 'p-1', { status: 'failed', currentStep: 'review' });

      await h.tick();
      await h.tick();

      expect(await events(h, id, 'run-needs-person')).toEqual([]);
      const { entries } = await h.db.app.get(PlanChatStore).read('a-1');
      expect(entries).toMatchObject([{ kind: 'stop', from: 'review', link: 'p-1' }]);
    }));

  describe('the end a run-needs-person event reports', () => {
    it('names a failed run, its step, no code and the heads of its work trees, and reads them only for a new key', () =>
      withHarness(async (h) => {
        h.setMain('web');
        const id = (await h.seedBacklog('one')).id as number;
        await h.seedTask(id, 'a', { runKey: 'a-1' });
        const heads = await seedEnded(h, 'a-1', { status: 'failed', currentStep: 'implement' });

        await h.tick();
        await h.tick();

        expect(await events(h, id, 'run-needs-person')).toMatchObject([
          {
            facts: {
              runKey: 'a-1',
              state: 'failed',
              endRun: 'a-1',
              endStep: 'implement',
              endCode: '',
              endHeads: heads,
            },
          },
        ]);
      }));

    it('names the epic itself when it is blocked in its own step', () =>
      withHarness(async (h) => {
        h.setMain('web');
        const id = (await h.seedBacklog('one')).id as number;
        await h.seedTask(id, 'a', { runKey: 'a-1' });
        await seedEnded(h, 'a-1', {
          status: 'waiting',
          currentStep: 'plan',
          reason: { code: 'GIT_RULES', message: 'refused' },
        });

        await h.tick();

        expect(await events(h, id, 'run-needs-person')).toMatchObject([
          { facts: { endRun: 'a-1', endStep: 'plan', endCode: 'GIT_RULES' } },
        ]);
      }));
  });

  it('writes run-done-without-request once for a done run with no merge request', () =>
    withHarness(async (h) => {
      h.setMain('web');
      const id = (await h.seedBacklog('one')).id as number;
      await h.seedTask(id, 'a', { runKey: 'a-1' });
      await h.seedDoneRun('a-1', []);

      await h.tick();
      await h.tick();

      expect(await events(h, id, 'run-done-without-request')).toMatchObject([{ facts: { slug: 'a', runKey: 'a-1' } }]);
    }));

  it('writes task-merged once when the layer merges a task', () =>
    withHarness(async (h) => {
      h.setMain('web');
      const id = (await h.seedBacklog('one')).id as number;
      await h.seedTask(id, 'a', { runKey: 'a-1' });
      await h.seedDoneRun('a-1', [{ repo: 'web', iid: 5 }]);

      await h.tick();
      await h.tick();

      expect(await events(h, id, 'task-merged')).toMatchObject([{ facts: { slug: 'a' } }]);
    }));

  it('tells the planner once per content that a waiting run cannot build its environment', () =>
    withHarness(async (h) => {
      h.setMain('web');
      const id = (await h.seedBacklog('one')).id as number;
      await h.seedTask(id, 'a', { runKey: 'a-1' });
      await h.seedDoneRun('a-1', []);
      await h.moveRun('a-1', { status: 'waiting', reason: { code: 'WAITS_FOR_MAIN', message: 'waits for web' } });
      const run = (await h.runs.findRun('a-1')) as NonNullable<Awaited<ReturnType<typeof h.runs.findRun>>>;
      const broken = (content: string) =>
        h.db.app
          .get(DocumentRepository)
          .putDocument(
            run,
            ENVIRONMENT_BUILD,
            JSON.stringify({ repository: 'web', file: '.swarmloop/Dockerfile', content, output: 'step 2 failed' }),
          );
      await broken('c1');

      await h.tick();
      await h.tick();
      expect(await events(h, id, 'environment-broken')).toMatchObject([
        { facts: { slug: 'a', runKey: 'a-1', repository: 'web', file: '.swarmloop/Dockerfile' } },
      ]);

      await broken('c2');
      await h.tick();
      expect(await events(h, id, 'environment-broken')).toHaveLength(2);
    }));

  it('tells nothing of a build that failed for a run that no longer waits on main', () =>
    withHarness(async (h) => {
      h.setMain('web');
      const id = (await h.seedBacklog('one')).id as number;
      await h.seedTask(id, 'a', { runKey: 'a-1' });
      await h.seedDoneRun('a-1', []);
      await h.moveRun('a-1', waitingRun);
      const run = (await h.runs.findRun('a-1')) as NonNullable<Awaited<ReturnType<typeof h.runs.findRun>>>;
      await h.db.app
        .get(DocumentRepository)
        .putDocument(run, ENVIRONMENT_BUILD, '{"repository":"web","file":"f","content":"c","output":"o"}');

      await h.tick();
      expect(await events(h, id, 'environment-broken')).toEqual([]);
    }));

  it('closes a requirement when its last covering task merges, and readies the milestone once its last requirement closes', () =>
    withHarness(async (h) => {
      h.setMain('web');
      const id = (await h.seedBacklog('one')).id as number;
      const milestone = (await h.seedMilestone(id, 1)).id as number;
      await h.seedRequirement(milestone, 'M1.R1');
      await h.seedRequirement(milestone, 'M1.R2');
      await h.seedTask(id, 'a', { milestoneId: milestone, covers: ['M1.R1'], runKey: 'a-1' });
      await h.seedTask(id, 'b', { milestoneId: milestone, covers: ['M1.R1', 'M1.R2'], runKey: 'b-1' });
      await h.seedDoneRun('a-1', [{ repo: 'web', iid: 5 }]);
      await h.seedDoneRun('b-1', [{ repo: 'web', iid: 6 }]);
      h.fake.refuseMerge('acme/web', 6, 'branch protected');
      await h.tick();
      expect(await events(h, id, 'requirement-ready')).toEqual([]);

      h.fake.refuseMerge('acme/web', 6, null);
      h.setMain('web');
      await h.tick();
      await h.tick();
      await h.tick();

      const statuses = (await h.backlogs.requirements(id)).map((requirement) => requirement.status);
      expect(statuses).toEqual(['closed', 'closed']);
      expect(await events(h, id, 'requirement-ready')).toHaveLength(2);
      expect(await events(h, id, 'milestone-ready')).toMatchObject([{ facts: { milestone: '1' } }]);
      expect((await h.backlogs.milestones(id))[0].status).toBe('active');
    }));

  it('raises milestone-ready once for an active milestone whose tasks are all merged or skipped and that has no requirements', () =>
    withHarness(async (h) => {
      const id = (await h.seedBacklog('one')).id as number;
      const milestone = (await h.seedMilestone(id, 1)).id as number;
      await h.seedTask(id, 'a', { milestoneId: milestone, status: 'merged' });
      await h.seedTask(id, 'b', { milestoneId: milestone, status: 'skipped' });

      await h.tick();
      await h.tick();

      expect(await events(h, id, 'milestone-ready')).toMatchObject([{ facts: { milestone: '1' } }]);
    }));

  it('asks the planner once for the files of every task that may start and has none, and again for the ones left', () =>
    withHarness(async (h) => {
      const id = (await h.seedBacklog('one')).id as number;
      const milestone = (await h.seedMilestone(id, 1)).id as number;
      await h.seedTask(id, 'b', { milestoneId: milestone, files: [] });
      await h.seedTask(id, 'a', { milestoneId: milestone, files: [] });

      await h.tick();
      await h.tick();
      expect(await events(h, id, 'tasks-need-files')).toMatchObject([{ facts: { tasks: 'a, b' } }]);

      await h.backlogs.saveTask({ ...(await h.task(id, 'a')), files: ['a.ts'] });
      await h.tick();
      await h.tick();
      expect((await events(h, id, 'tasks-need-files')).map((event) => event.facts.tasks)).toEqual(['b', 'a, b']);
    }));

  it('asks for no files for a task that names them, one that has started, a settled one or an item outside a milestone', () =>
    withHarness(async (h) => {
      const id = (await h.seedBacklog('one')).id as number;
      const milestone = (await h.seedMilestone(id, 1)).id as number;
      await h.seedTask(id, 'named', { milestoneId: milestone });
      await h.seedTask(id, 'running', { milestoneId: milestone, files: [], runKey: 'running-1', status: 'running' });
      await h.seedTask(id, 'done', { milestoneId: milestone, files: [], status: 'merged' });
      await h.seedTask(id, 'item', { files: [] });

      await h.tick();

      expect(await events(h, id, 'tasks-need-files')).toEqual([]);
    }));

  it('closes a requirement for a task MergeWatch saw merged, in a paused backlog and a milestone that is not active', () =>
    withHarness(async (h) => {
      h.setMain('web');
      const id = (await h.seedBacklog('one', { paused: true })).id as number;
      const milestone = (await h.seedMilestone(id, 2, 'proposed')).id as number;
      await h.seedRequirement(milestone, 'M2.R1');
      await h.seedTask(id, 'a', { milestoneId: milestone, covers: ['M2.R1'], runKey: 'a-1' });
      const at = '2026-11-12T10:00:00Z';
      await h.seedDoneRun('a-1', [{ repo: 'web', iid: 5 }], {
        merged: { 'acme/web': { sha: 'abc', by: 'bob', at, url: null } },
      });
      await h.backlogs.saveTask({ ...(await h.task(id, 'a')), status: 'merged' });

      await h.tick();

      expect((await h.backlogs.requirements(id))[0].status).toBe('closed');
      expect(await events(h, id, 'requirement-ready')).toHaveLength(1);
      expect(await events(h, id, 'milestone-ready')).toEqual([]);
    }));

  it('leaves a requirement no task covers open, and its milestone not ready', () =>
    withHarness(async (h) => {
      h.setMain('web');
      const id = (await h.seedBacklog('one')).id as number;
      const milestone = (await h.seedMilestone(id, 1)).id as number;
      await h.seedRequirement(milestone, 'M1.R1');
      await h.seedTask(id, 'a', { milestoneId: milestone, runKey: 'a-1' });
      await h.seedDoneRun('a-1', [{ repo: 'web', iid: 5 }]);

      await h.tick();
      await h.tick();

      expect((await h.backlogs.requirements(id))[0].status).toBe('open');
      expect(await events(h, id, 'requirement-ready')).toEqual([]);
      expect(await events(h, id, 'milestone-ready')).toEqual([]);
    }));

  it('writes the refusal events through the same writer, once per head', () =>
    withHarness(async (h) => {
      h.setMain('web');
      const id = (await h.seedBacklog('one')).id as number;
      await h.seedTask(id, 'a', { runKey: 'a-1' });
      await h.seedDoneRun('a-1', [{ repo: 'web', iid: 5 }]);
      h.fake.refuseMerge('acme/web', 5, 'branch protected');

      await h.tick();
      await h.tick();

      expect(await events(h, id, 'merge-refused')).toMatchObject([
        { facts: { task: 'a', repository: 'web', message: 'branch protected' } },
      ]);
    }));

  it('writes run-chat once per planner reply, with the person messages since the last reply (newest first)', () =>
    withHarness(async (h) => {
      h.setMain('web');
      const id = (await h.seedBacklog('one')).id as number;
      await h.seedTask(id, 'a', { runKey: 'a-1' });
      await h.seedDoneRun('a-1', []);
      const chat = h.db.app.get(PlanChatStore);
      const entry = (key: string, role: 'person' | 'planner', text: string) =>
        ({ key, role, text, at: '2026-01-01T00:00:00.000Z', state: 'taken' }) as const;

      await chat.appendEntry('a-1', entry('m1', 'person', 'use the small one'));
      await h.tick();
      expect(await events(h, id, 'run-chat')).toEqual([]);

      await chat.appendEntry('a-1', entry('r1', 'planner', 'done, small one'));
      await h.tick();
      await h.tick();
      await chat.appendEntry('a-1', entry('m2', 'person', 'and rename it'));
      await chat.appendEntry('a-1', entry('r2', 'planner', 'renamed'));
      await h.tick();

      expect((await events(h, id, 'run-chat')).map((event) => event.facts)).toEqual([
        { slug: 'a', runKey: 'a-1', message: 'and rename it', reply: 'renamed' },
        { slug: 'a', runKey: 'a-1', message: 'use the small one', reply: 'done, small one' },
      ]);
    }));

  it('writes a message to a subtask of a started epic and its reply as one run-chat event of the parent run, once', () =>
    withHarness(async (h) => {
      h.setMain('web');
      const id = (await h.seedBacklog('one')).id as number;
      await h.seedTask(id, 'a', { runKey: 'a-1' });
      await h.seedDoneRun('a-1', []);
      await h.db.app.get(PlanChatStore).appendEntry('a-1', {
        key: 'exchange-a-1-b-t1',
        role: 'planner',
        kind: 'info',
        text: 'Maksym → b: use a cursor',
        reply: 'Done, a cursor.',
        link: 'a-1-b',
        at: '2026-01-01T00:00:00.000Z',
        state: 'taken',
      });
      await h.tick();
      await h.tick();

      expect((await events(h, id, 'run-chat')).map((event) => event.facts)).toEqual([
        { slug: 'a', runKey: 'a-1', message: 'Maksym → b: use a cursor', reply: 'Done, a cursor.' },
      ]);
    }));

  it('writes run-needs-person on the epic, with the question, when a subtask question reaches the starter', () =>
    withHarness(async (h) => {
      h.setMain('web');
      const id = (await h.seedBacklog('one')).id as number;
      await h.seedTask(id, 'a', { runKey: 'a-1' });
      await h.seedDoneRun('a-1', []);
      await h.moveRun('a-1', {
        status: 'waiting',
        currentStep: 'implement',
        reason: { code: 'SUBTASK_WAITING', message: 'waiting' },
      });
      await h.markSplit('a-1');
      const runs = h.db.app.get(RunRepository);
      const documents = h.db.app.get(DocumentRepository);
      const epic = (await runs.findRun('a-1'))!;
      const child = await runs.openSubtask('a-1-b', epic.id, 'b');
      const conversation = { chat: h.db.app.get(PlanChatStore), clock: h.db.clock } as unknown as PlanConversation;
      const planner = new SubtaskPlannerAnswer(documents, undefined as never, undefined as never, conversation);
      const chain = new PlannerChain(
        {
          askAbout: () => Promise.resolve(null),
          handUp: (parent, taskId, text, lines) => planner.handUp(parent, taskId, text, lines),
        },
        conversation,
        documents,
        runs,
      );

      // The planner of the backlog already passed the question on, so it waits for the person who started the run.
      const line = askedQuestion('b', 'b needs c: which retry policy wins', h.db.clock.iso()).question;
      await documents.putDocument(
        epic,
        ARTIFACTS.passedOn.kind,
        ARTIFACTS.passedOn.format([{ question: line, line: 'Only you can choose.', at: h.db.clock.iso() }]),
      );

      const asked = await chain.askUp(child, { from: 'implement', text: 'b needs c: which retry policy wins' }, 1);
      await h.tick();
      await h.tick();

      expect(asked.asked).toBe('starter');
      const stored = readStoredQuestions((await documents.latestBody('a-1', 'question_parts')) ?? '');
      expect(stored.map(({ parts }) => parts.decide)).toEqual(['b needs c: which retry policy wins']);
      expect(stored.map(({ parts }) => parts.sides.map((side) => side.who))).toEqual([['epic planner']]);
      // The part's question holds only the part: the part waits for the person, so it tells them, once.
      const holds = new QuestionHolds(
        documents,
        h.db.app.get(CheckoutRepository),
        runs,
        h.db.app.get(BacklogRepository),
      );
      await releaseAsked(runs, holds, 'a-1-b');
      await h.tick();
      await h.tick();
      expect((await events(h, id, 'run-needs-person')).map((event) => event.facts)).toMatchObject([
        { slug: 'a', runKey: 'a-1-b' },
      ]);
    }));

  it('tells the person again when the same part asks them a second time, once for each wait', () =>
    withHarness(async (h) => {
      h.setMain('web');
      const id = (await h.seedBacklog('one')).id as number;
      await h.seedTask(id, 'a', { runKey: 'a-1' });
      await h.seedDoneRun('a-1', []);
      await h.moveRun('a-1', {
        status: 'waiting',
        currentStep: 'implement',
        reason: { code: 'SUBTASKS_RUNNING', message: 'waiting for its parts' },
      });
      await h.markSplit('a-1');
      await h.seedPart('a-1', 'a-1-b', { status: 'running', currentStep: 'implement' });
      const runs = h.db.app.get(RunRepository);
      const asks = async () => {
        const part = (await runs.findRun('a-1-b'))!;
        await runs.release(part, { status: 'waiting', facts: { needsAnswers: true, epicPlanner: true } });
        await h.tick();
        await h.tick();
        return (await runs.findRun('a-1-b'))!;
      };

      const first = await asks();
      expect(await events(h, id, 'run-needs-person')).toHaveLength(1);

      // The person answers and the part goes on; later it asks again.
      await h.moveRun('a-1-b', { status: 'running', currentStep: 'implement' });
      h.db.clock.advance(60_000);
      const second = await asks();

      expect((await events(h, id, 'run-needs-person')).map((event) => event.facts)).toMatchObject([
        { slug: 'a', runKey: 'a-1-b' },
        { slug: 'a', runKey: 'a-1-b' },
      ]);
      const since = [first, second].map((run) => storedState(run).reason?.since);
      expect(since[0]).toBeTruthy();
      expect(since[1]).toBeTruthy();
      expect(since[1]).not.toBe(since[0]);
    }));

  it('reads no run of a settled task', () =>
    withHarness(async (h) => {
      h.setMain('web');
      const id = (await h.seedBacklog('one')).id as number;
      const meter = meterDatabase(h.db.app.get(DataSource));
      const merged = async (slug: string) => {
        await h.seedTask(id, slug, { runKey: `${slug}-1` });
        await h.seedDoneRun(`${slug}-1`, [{ repo: 'web', iid: 5 }]);
      };
      await merged('a');
      await h.tick();
      await h.tick();
      const one = (await meter.measure(() => h.tick())).statements;

      for (const slug of ['b', 'c', 'd']) await merged(slug);
      await h.tick();
      await h.tick();
      const four = (await meter.measure(() => h.tick())).statements;

      expect(await events(h, id, 'task-merged')).toHaveLength(4);
      expect(four).toBe(one);
    }));

  it('sends the same statements for three backlogs with a run that needs a person as for one, and none to look a told key up', () =>
    withHarness(async (h) => {
      h.setMain('web');
      const meter = meterDatabase(h.db.app.get(DataSource));
      const backlogWithFailedRun = async (name: string) => {
        const id = (await h.seedBacklog(name)).id as number;
        await h.seedTask(id, 'a', { runKey: `${name}-1` });
        await h.seedDoneRun(`${name}-1`, []);
        await h.moveRun(`${name}-1`, {
          status: 'failed',
          reason: { code: 'GIT_AUTH', message: 'the login was refused' },
        });
        return id;
      };
      const first = await backlogWithFailedRun('one');
      await h.tick();
      await h.tick();
      const one = await meter.measure(() => h.tick());

      const others = [await backlogWithFailedRun('two'), await backlogWithFailedRun('three')];
      await h.tick();
      await h.tick();
      const three = await meter.measure(() => h.tick());

      for (const id of [first, ...others]) expect(await events(h, id, 'run-needs-person')).toHaveLength(1);
      expect(three.statements).toBe(one.statements);
      expect(three.sources.filter((source) => source.includes('"backlog_events"') && source.includes('COUNT'))).toEqual(
        [],
      );
    }));

  it("writes run-asks-planner and holds the stop of a part two levels below the task's run once", () =>
    withHarness(async (h) => {
      h.setMain('web');
      const id = (await h.seedBacklog('one')).id as number;
      await h.seedTask(id, 'a', { runKey: 'a-1' });
      await h.seedDoneRun('a-1', []);
      const blocked = {
        status: 'waiting' as const,
        currentStep: 'implement',
        reason: { code: 'SUBTASK_BLOCKED', message: 'a part is blocked' },
      };
      await h.moveRun('a-1', blocked);
      await h.seedPart('a-1', 'p-1', blocked);
      await h.seedPart('p-1', 'pp-1', { status: 'failed', currentStep: 'review' });
      const asking = await h.seedPart('p-1', 'pp-2', { status: 'waiting', currentStep: 'research' });
      await h.db.app.get(DocumentRepository).putDocument(asking, 'questions', '- Which store?\n');

      await h.tick();
      await h.tick();

      expect(await events(h, id, 'run-asks-planner')).toMatchObject([
        { facts: { slug: 'a', runKey: 'pp-2', questionId: 'Which store?' } },
      ]);
      expect(await events(h, id, 'run-needs-person')).toEqual([]);
      const { entries } = await h.db.app.get(PlanChatStore).read('p-1');
      expect(entries).toMatchObject([{ kind: 'stop', from: 'review', link: 'pp-1' }]);
    }));

  it('tells environment-broken for a part that waits on main', () =>
    withHarness(async (h) => {
      h.setMain('web');
      const id = (await h.seedBacklog('one')).id as number;
      await h.seedTask(id, 'a', { runKey: 'a-1' });
      await h.seedDoneRun('a-1', []);
      await h.moveRun('a-1', {
        status: 'waiting',
        currentStep: 'implement',
        reason: { code: 'SUBTASK_BLOCKED', message: 'a part is blocked' },
      });
      const part = await h.seedPart('a-1', 'p-1', {
        status: 'waiting',
        reason: { code: 'WAITS_FOR_MAIN', message: 'waits for web' },
      });
      await h.db.app
        .get(DocumentRepository)
        .putDocument(part, ENVIRONMENT_BUILD, '{"repository":"web","file":"f","content":"c","output":"o"}');

      await h.tick();
      await h.tick();

      expect(await events(h, id, 'environment-broken')).toMatchObject([
        { facts: { slug: 'a', runKey: 'p-1', repository: 'web', file: 'f' } },
      ]);
    }));
});
