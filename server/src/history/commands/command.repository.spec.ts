import { DataSource } from 'typeorm';

import { CommandRepository } from './command.repository';
import { CommandEntity } from '../entities';
import { repositoryDatabase } from '../repository.spec-helpers';
import { RunRepository } from '../runs/run.repository';

const DAY_MS = 86_400_000;

describe('CommandRepository', () => {
  it('lists two commands created in the same millisecond in the order they were stored', async () => {
    const db = await repositoryDatabase();
    try {
      const run = await db.app.get(RunRepository).begin('run-1', 'implement');
      const commands = db.app.get(CommandRepository);
      const now = '2026-11-28T10:00:00.000Z';
      const row = (id: string, key: string): Partial<CommandEntity> => ({
        id,
        runId: run.id,
        scope: null,
        type: 'rebase',
        payload: '{}',
        idempotencyKey: key,
        expectedRevision: null,
        actor: null,
        state: 'accepted',
        result: null,
        createdAt: now,
        updatedAt: now,
      });
      const store = db.app.get(DataSource).getRepository(CommandEntity);
      await store.insert(row('ffffffff-0000-4000-8000-000000000000', 'b-first'));
      await store.insert(row('00000000-0000-4000-8000-000000000000', 'a-second'));

      expect((await commands.listForRun(run.id)).map((command) => command.idempotencyKey)).toEqual([
        'b-first',
        'a-second',
      ]);
    } finally {
      await db.close();
    }
  });

  it('removes the ended commands of no run that ended before the limit, and keeps the rest', async () => {
    const db = await repositoryDatabase();
    try {
      const run = await db.app.get(RunRepository).begin('run-1', 'implement');
      const commands = db.app.get(CommandRepository);
      const scoped = async (type: 'create-repository' | 'remote-refresh', idempotencyKey: string) =>
        (await commands.acceptScoped({ type, scope: 'repositories:ann', payload: {}, idempotencyKey, actor: 'ann' }))
          .command.id;
      const oldSucceeded = await scoped('create-repository', 'old-succeeded');
      const oldFailed = await scoped('remote-refresh', 'old-failed');
      const executing = await scoped('remote-refresh', 'executing');
      const accepted = await scoped('remote-refresh', 'accepted');
      await commands.finish(oldSucceeded, 'succeeded', {});
      await commands.finish(oldFailed, 'failed', { message: 'no' });
      await commands.start(executing);
      const now = db.clock.iso();
      const runCommand = '00000000-0000-4000-8000-000000000001';
      await db.app.get(DataSource).getRepository(CommandEntity).insert({
        id: runCommand,
        runId: run.id,
        scope: null,
        type: 'rebase',
        payload: '{}',
        idempotencyKey: 'run-command',
        expectedRevision: null,
        actor: null,
        state: 'succeeded',
        result: null,
        createdAt: now,
        updatedAt: now,
      });
      db.clock.advance(2 * DAY_MS);
      const newerEnded = await scoped('remote-refresh', 'newer-ended');
      await commands.finish(newerEnded, 'succeeded', {});
      db.clock.advance(2 * DAY_MS);

      const removed = await commands.removeEndedOfNoRun(new Date(db.clock.now() - 3 * DAY_MS).toISOString());

      expect(removed).toBe(2);
      expect(await commands.find(oldSucceeded)).toBeNull();
      expect(await commands.find(oldFailed)).toBeNull();
      for (const id of [executing, accepted, newerEnded, runCommand]) {
        expect(await commands.find(id)).not.toBeNull();
      }
    } finally {
      await db.close();
    }
  });
});
