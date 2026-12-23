import { DataSource } from 'typeorm';
import { PLAN_CHAT_KIND, type PlanChatEntry } from '../../contract/backlog/plan-chat';
import { LEGACY_MACHINE } from '../../contract/people/people';
import { REASON } from '../../contract/states/run-state';
import { personMessagesOf } from '../../api/stats/person';
import { BacklogMessageEntity } from '../backlog/planner.entities';
import { CommandEntity, DocumentEntity, RunEntity } from '../entities';
import { repositoryDatabase } from '../repository.spec-helpers';
import { StatsRepository } from '../stats/stats.repository';
import { isPersonPrompt, personChatEntries, personMoments } from './person-messages';

const SINCE = '2026-11-01T00:00:00.000Z';
const OLD = '2026-10-01T00:00:00.000Z';
const NEW = '2026-11-05T00:00:00.000Z';

function run(key: string, createdAt: string, extra: Partial<RunEntity> = {}): Partial<RunEntity> {
  return {
    key,
    status: 'running',
    currentStep: 'implement',
    runtime: 'claude',
    codeHost: '',
    createdAt,
    updatedAt: createdAt,
    ...extra,
  };
}

function entry(key: string, role: 'person' | 'planner', at: string, kind?: PlanChatEntry['kind']): PlanChatEntry {
  return { key, role, text: 't', at, state: 'taken', ...(kind ? { kind } : {}) };
}

function chat(entries: PlanChatEntry[]): string {
  return JSON.stringify({ entries, revisions: [] });
}

describe('isPersonPrompt', () => {
  it('holds for a top-level run a person started, and for no other', () => {
    const person = { parentRunId: null, planned: 0, startedBy: 'ada' };

    expect(isPersonPrompt(person)).toBe(true);
    expect(isPersonPrompt({ ...person, startedBy: LEGACY_MACHINE })).toBe(false);
    expect(isPersonPrompt({ ...person, startedBy: null })).toBe(false);
    expect(isPersonPrompt({ ...person, planned: 1 })).toBe(false);
    expect(isPersonPrompt({ ...person, parentRunId: 4 })).toBe(false);
  });
});

describe('personChatEntries', () => {
  it('keeps a person message, and leaves out the planner, a question, and the entry of a counted answer', () => {
    const body = chat([
      entry('message-a', 'person', NEW),
      entry('message-b', 'person', NEW),
      entry('q', 'planner', NEW, 'question'),
      entry('r', 'planner', NEW),
      entry('a', 'person', NEW, 'answer'),
      entry('message-c', 'person', OLD),
    ]);

    expect(personChatEntries(body, ['a'])).toEqual([{ at: NEW }, { at: OLD }]);
  });
});

describe('personMoments', () => {
  it('counts as personMessagesOf does, with no range start and with one', async () => {
    const db = await repositoryDatabase();
    try {
      const data = db.app.get(DataSource);
      const [prompted, machine, , quiet, , old] = await data.getRepository(RunEntity).save([
        run('prompted', NEW, { startedBy: 'ada' }),
        run('machine', NEW, { startedBy: null }),
        run('legacy', NEW, { startedBy: LEGACY_MACHINE }),
        run('quiet', NEW, { startedBy: 'ada' }),
        run('planned', NEW, {
          startedBy: 'ada',
          state: 'waiting',
          stateReason: JSON.stringify({ code: REASON.notStarted, message: 'm', on: 'backlog', since: NEW }),
        }),
        run('old', OLD, { startedBy: 'ada' }),
      ]);
      await data.getRepository(RunEntity).save([run('subtask', NEW, { startedBy: 'ada', parentRunId: prompted.id })]);
      const command = (id: string, runId: number, actor: string | null, at: string): Partial<CommandEntity> => ({
        id,
        runId,
        type: 'answer',
        payload: '{}',
        actor,
        state: 'done',
        createdAt: at,
        updatedAt: at,
      });
      await data
        .getRepository(CommandEntity)
        .save([
          command('c1', prompted.id, 'ada', NEW),
          command('c2', prompted.id, null, NEW),
          command('c3', old.id, 'ada', OLD),
          { ...command('c4', prompted.id, 'ada', NEW), type: 'resume' },
        ]);
      const document = (runId: number, body: string, createdAt: string): Partial<DocumentEntity> => ({
        runId,
        stepStatId: 0,
        kind: PLAN_CHAT_KIND,
        attempt: 1,
        body,
        path: 'p',
        createdAt,
      });
      await data
        .getRepository(DocumentEntity)
        .save([
          document(prompted.id, chat([entry('message-x', 'person', OLD)]), OLD),
          document(
            prompted.id,
            chat([
              entry('message-x', 'person', OLD),
              entry('message-c1', 'person', NEW),
              entry('m2', 'person', NEW),
              entry('p1', 'planner', NEW),
              entry('q1', 'planner', NEW, 'question'),
              entry('i1', 'person', NEW, 'info'),
            ]),
            NEW,
          ),
          document(quiet.id, chat([entry('m3', 'person', NEW)]), NEW),
          document(machine.id, 'not json', NEW),
        ]);
      const message = (key: string, author: string, kind: string, at: string): Partial<BacklogMessageEntity> => ({
        backlogId: 1,
        messageKey: key,
        author,
        kind,
        text: 't',
        createdAt: at,
      });
      await data
        .getRepository(BacklogMessageEntity)
        .save([
          message('a', 'person', 'message', NEW),
          message('b', 'planner', 'message', NEW),
          message('c', 'person', 'message', OLD),
          message('d', 'person', 'reply', NEW),
        ]);

      const moments = await data.transaction((manager) => personMoments(manager, 'all'));
      const stats = db.app.get(StatsRepository);

      for (const since of [null, SINCE]) {
        const counted = moments.filter(({ at }) => since === null || at >= since).length;
        expect(counted).toBe(personMessagesOf(await stats.read(since), since));
      }
      // 3 prompts, 2 answers, 3 plan chat entries and 2 backlog messages.
      expect(moments).toHaveLength(10);
    } finally {
      await db.close();
    }
  });

  it('gives the moments of the runs listed only, with no backlog message', async () => {
    const db = await repositoryDatabase();
    try {
      const data = db.app.get(DataSource);
      const [first, second] = await data
        .getRepository(RunEntity)
        .save([run('first', NEW, { startedBy: 'ada' }), run('second', OLD, { startedBy: 'bob' })]);
      await data
        .getRepository(BacklogMessageEntity)
        .save([{ backlogId: 1, messageKey: 'a', author: 'person', kind: 'message', text: 't', createdAt: NEW }]);

      await data.transaction(async (manager) => {
        await expect(personMoments(manager, [first.id])).resolves.toEqual([{ at: NEW, runId: first.id }]);
        await expect(personMoments(manager, [second.id])).resolves.toEqual([{ at: OLD, runId: second.id }]);
        await expect(personMoments(manager, [])).resolves.toEqual([]);
        await expect(personMoments(manager, 'all')).resolves.toContainEqual({ at: NEW, backlogId: 1 });
      });
    } finally {
      await db.close();
    }
  });
});
