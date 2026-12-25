import { DataSource } from 'typeorm';
import { measureStatements } from '../../testing/query-count.spec-helpers';
import { RunEntity } from '../entities';
import { repositoryDatabase } from '../repository.spec-helpers';
import {
  addChatSpend,
  addToParent,
  addToQuarter,
  addToTotals,
  limitKey,
  negated,
  NO_SPLIT,
  quarterOf,
  returnFigures,
  runScope,
  scopeOfRow,
  scopesOf,
} from './figure-writes';

function run(key: string, extra: Partial<RunEntity> = {}): Partial<RunEntity> {
  return {
    key,
    status: 'running',
    currentStep: 'implement',
    runtime: 'claude',
    codeHost: '',
    createdAt: '2026-11-05T00:00:00.000Z',
    updatedAt: '2026-11-05T00:00:00.000Z',
    ...extra,
  };
}

async function database() {
  const db = await repositoryDatabase();
  return { db, data: db.app.get(DataSource) };
}

describe('quarterOf', () => {
  it('gives the start of the UTC quarter hour of a time', () => {
    expect(quarterOf('2026-11-05T10:00:00.000Z')).toBe('2026-11-05T10:00:00.000Z');
    expect(quarterOf('2026-11-05T10:14:59.999Z')).toBe('2026-11-05T10:00:00.000Z');
    expect(quarterOf('2026-11-05T10:15:00.000Z')).toBe('2026-11-05T10:15:00.000Z');
    expect(quarterOf('2026-11-05T10:59:30.000Z')).toBe('2026-11-05T10:45:00.000Z');
  });
});

describe('the add helpers', () => {
  it('add to the quarter row of the time and split, and add again when called again', async () => {
    const { db, data } = await database();
    try {
      const split = {
        backlogId: 3,
        milestoneId: null,
        step: 'implement',
        runtime: 'claude',
        model: 'm',
        effort: 'high',
      };
      const figures = {
        usd: 0.5,
        tokensIn: 100,
        visits: 1,
        limits: { 'done|': 1 },
        returns: { review: 1 },
        reasons: { '["review","review_quality"]': 1 },
      };
      await data.transaction(async (manager) => {
        await addToQuarter(manager, '2026-11-05T10:07:00.000Z', split, figures);
        await addToQuarter(manager, '2026-11-05T10:14:59.000Z', split, { ...figures, limits: { 'failed|idle': 2 } });
        await addToQuarter(manager, '2026-11-05T10:15:00.000Z', split, figures);
        await addToQuarter(manager, '2026-11-05T10:07:00.000Z', NO_SPLIT, { usd: 1 });
        await addToQuarter(manager, '2026-11-05T10:08:00.000Z', NO_SPLIT, { usd: 2, ciReturns: { only: 1 } });
      });

      const found = await data.query<Record<string, unknown>[]>('SELECT * FROM figure_quarters ORDER BY at, step');
      expect(found).toHaveLength(3);
      expect(found[0]).toMatchObject({
        at: '2026-11-05T10:00:00.000Z',
        backlog_id: null,
        milestone_id: null,
        step: '',
        usd: 3,
        ci_returns: { only: 1 },
      });
      expect(found[1]).toMatchObject({
        at: '2026-11-05T10:00:00.000Z',
        backlog_id: 3,
        milestone_id: null,
        step: 'implement',
        runtime: 'claude',
        model: 'm',
        effort: 'high',
        usd: 1,
        tokens_in: 200,
        visits: 2,
        limits: { 'done|': 1, 'failed|idle': 2 },
        returns: { review: 2 },
        reasons: { '["review","review_quality"]': 2 },
      });
      expect(found[2]).toMatchObject({ at: '2026-11-05T10:15:00.000Z', usd: 0.5, tokens_in: 100, visits: 1 });
    } finally {
      await db.close();
    }
  });

  it('add to the totals of every scope in one statement, and keep the priciest epic that costs more', async () => {
    const { db, data } = await database();
    try {
      const scopes = ['all', 'backlog:1', 'milestone:2'];
      const { counted } = await measureStatements(data, () =>
        data.transaction(async (manager) => {
          await addToTotals(manager, scopes, {
            taskUsd: 2,
            tokens: 10,
            returns: { review: 1 },
            priciestEpic: { key: 'A', usd: 5 },
          });
          await addToTotals(manager, scopes, {
            taskUsd: 2,
            tokens: 10,
            returns: { review: 1, pipeline: 1 },
            priciestEpic: { key: 'B', usd: 9 },
          });
          await addToTotals(manager, ['all'], { epicsMerged: 1, priciestEpic: { key: 'C', usd: 7 } });
          await addToTotals(manager, [], { taskUsd: 1 });
        }),
      );
      expect(counted.filter(({ text }) => text.includes('figure_totals'))).toHaveLength(3);

      const found = await data.query<Record<string, unknown>[]>('SELECT * FROM figure_totals ORDER BY scope');
      expect(found).toHaveLength(3);
      expect(found[0]).toMatchObject({
        scope: 'all',
        task_usd: 4,
        tokens: 20,
        epics_merged: 1,
        priciest_epic_usd: 9,
        priciest_epic_key: 'B',
        returns: { review: 2, pipeline: 1 },
      });
      expect(found[1]).toMatchObject({
        scope: 'backlog:1',
        task_usd: 4,
        priciest_epic_key: 'B',
        returns: found[0].returns,
      });
      expect(found[2]).toMatchObject({ scope: 'milestone:2', task_usd: 4, tokens: 20, priciest_epic_usd: 9 });
    } finally {
      await db.close();
    }
  });

  it('add a subtask to its parent and a call to its chat', async () => {
    const { db, data } = await database();
    try {
      const [parent] = await data.getRepository(RunEntity).save([run('epic')]);
      await data.transaction(async (manager) => {
        await addToParent(manager, parent.id, { usd: 1.5, tokens: 10, returns: 1, activeMs: 100 });
        await addToParent(manager, parent.id, { usd: 1.5, tokens: 10, returns: 0, activeMs: 50 });
        await addChatSpend(manager, 'chat-1', 0.25);
        await addChatSpend(manager, 'chat-1', 0.5);
        await addChatSpend(manager, 'chat-2', 1);
      });

      const kept = await data.getRepository(RunEntity).findOneByOrFail({ id: parent.id });
      expect(kept).toMatchObject({ subtasksUsd: 3, subtasksTokens: 20, subtasksReturns: 1, subtasksActiveMs: 150 });
      const chats = await data.query<{ chat_id: string; usd: number }[]>('SELECT * FROM chat_spend ORDER BY chat_id');
      expect(chats).toEqual([
        { chat_id: 'chat-1', usd: 0.75 },
        { chat_id: 'chat-2', usd: 1 },
      ]);
    } finally {
      await db.close();
    }
  });

  it('subtract what negated figures carry, and drop a count that comes to zero', async () => {
    const { db, data } = await database();
    try {
      const figures = { usd: 2, visits: 1, limits: { 'done|': 1, 'failed|idle': 2 } };
      await data.transaction(async (manager) => {
        await addToQuarter(manager, '2026-11-05T10:07:00.000Z', NO_SPLIT, figures);
        await addToQuarter(
          manager,
          '2026-11-05T10:08:00.000Z',
          NO_SPLIT,
          negated({ ...figures, limits: { 'done|': 1 } }),
        );
        await addToTotals(manager, ['all'], { taskUsd: 3, returns: { review: 1 } });
        await addToTotals(manager, ['all'], negated({ taskUsd: 3, returns: { review: 1 } }));
      });

      const [quarter] = await data.query<{ usd: number; visits: number; limits: object }[]>(
        'SELECT usd, visits, limits FROM figure_quarters',
      );
      expect(quarter).toEqual({ usd: 0, visits: 0, limits: { 'failed|idle': 2 } });
      const [total] = await data.query<{ task_usd: number; returns: object }[]>(
        `SELECT task_usd, returns FROM figure_totals WHERE scope = 'all'`,
      );
      expect(total).toEqual({ task_usd: 0, returns: {} });
    } finally {
      await db.close();
    }
  });
});

describe('runScope', () => {
  it('gives the scopes of the top-level run, and the items scope only for a task with no milestone', async () => {
    const { db, data } = await database();
    try {
      const [inMilestone, loose, bare] = await data
        .getRepository(RunEntity)
        .save([
          run('in-milestone', { backlogId: 4, milestoneId: 9 }),
          run('loose', { backlogId: 4, milestoneId: null }),
          run('bare'),
        ]);
      const [child] = await data.getRepository(RunEntity).save([run('child', { parentRunId: inMilestone.id })]);

      await data.transaction(async (manager) => {
        await expect(runScope(manager, inMilestone.id)).resolves.toEqual({
          backlogId: 4,
          milestoneId: 9,
          scopes: ['all', 'backlog:4', 'milestone:9'],
        });
        await expect(runScope(manager, child.id)).resolves.toMatchObject({
          scopes: ['all', 'backlog:4', 'milestone:9'],
        });
        await expect(runScope(manager, loose.id)).resolves.toEqual({
          backlogId: 4,
          milestoneId: null,
          scopes: ['all', 'backlog:4', 'items:4'],
        });
        await expect(runScope(manager, bare.id)).resolves.toEqual({
          backlogId: null,
          milestoneId: null,
          scopes: ['all'],
        });
      });
    } finally {
      await db.close();
    }
  });

  it('gives the scopes of a row the caller holds, and reads only for a subtask', async () => {
    const { db, data } = await database();
    try {
      const [inMilestone, loose, bare] = await data
        .getRepository(RunEntity)
        .save([
          run('in-milestone', { backlogId: 4, milestoneId: 9 }),
          run('loose', { backlogId: 4, milestoneId: null }),
          run('bare'),
        ]);
      const [child] = await data.getRepository(RunEntity).save([run('child', { parentRunId: inMilestone.id })]);

      const { result, counted } = await measureStatements(data, () =>
        data.transaction((manager) => Promise.all([inMilestone, loose, bare].map((held) => scopeOfRow(manager, held)))),
      );
      expect(counted.filter(({ text }) => text.includes('top.'))).toHaveLength(0);
      expect(result).toEqual([
        { backlogId: 4, milestoneId: 9, scopes: ['all', 'backlog:4', 'milestone:9'] },
        { backlogId: 4, milestoneId: null, scopes: ['all', 'backlog:4', 'items:4'] },
        { backlogId: null, milestoneId: null, scopes: ['all'] },
      ]);

      const { counted: subtask } = await measureStatements(data, () =>
        data.transaction(async (manager) => {
          await expect(scopeOfRow(manager, child)).resolves.toMatchObject({
            scopes: ['all', 'backlog:4', 'milestone:9'],
          });
        }),
      );
      expect(subtask.filter(({ text }) => text.includes('top.'))).toHaveLength(1);
    } finally {
      await db.close();
    }
  });

  it('gives a turn or a backlog message the milestone scope only when it has a milestone, and never the items scope', () => {
    expect(scopesOf(4, 9)).toEqual(['all', 'backlog:4', 'milestone:9']);
    expect(scopesOf(4, null)).toEqual(['all', 'backlog:4']);
  });
});

describe('the raw keys', () => {
  it('key a visit end by its status and kill reason', () => {
    expect(limitKey('failed', 'idle')).toBe('failed|idle');
    expect(limitKey('done', null)).toBe('done|');
  });

  it('count a checks return by its counter, its reason and each failed command', () => {
    expect(
      returnFigures({
        counter: 'implement',
        reason: 'required checks failed',
        detail: JSON.stringify({ commands: ['lint', 'test'] }),
      }),
    ).toEqual({
      returns: { implement: 1 },
      reasons: {
        '["implement","required checks failed"]': 1,
        '["implement","required checks failed","lint"]': 1,
        '["implement","required checks failed","test"]': 1,
      },
    });
  });

  it('count a pipeline return as CI only with its jobs, or as one after passing checks', () => {
    const only = returnFigures({
      counter: 'pipeline',
      reason: 'ci',
      detail: JSON.stringify({ ciOnly: true, jobs: ['unit', 'unit', 'e2e'] }),
    });
    const withChecks = returnFigures({ counter: 'pipeline', reason: 'ci', detail: JSON.stringify({ jobs: ['unit'] }) });

    expect(only.ciReturns).toEqual({ only: 1, 'job:unit': 2, 'job:e2e': 1 });
    expect(withChecks.ciReturns).toEqual({ withChecks: 1 });
  });
});
