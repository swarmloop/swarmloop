import 'reflect-metadata';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { DataSource } from 'typeorm';
import { DropPersonalSplit1795600000000 } from './1795600000000-drop-personal-split';
import { migrations } from './index';
import { insert, oldDatabaseOptions } from './migration-insert.spec-helpers';

describe('DropPersonalSplit migration', () => {
  it('deletes every stored split row and keeps the other settings', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-drop-split-'));
    const old = new DataSource({
      ...oldDatabaseOptions(root),
      migrations: migrations.slice(0, migrations.indexOf(DropPersonalSplit1795600000000)),
    });
    await old.initialize();
    try {
      await insert(old, 'user_settings', { login: 'ada', key: 'split', value: 'true' });
      await insert(old, 'user_settings', { login: 'ada', key: 'agents', value: '{}' });
      await insert(old, 'user_settings', { login: 'grace', key: 'split', value: 'false' });
      const runner = old.createQueryRunner();
      try {
        await new DropPersonalSplit1795600000000().up(runner);
      } finally {
        await runner.release();
      }
      expect(await old.query('SELECT login, key, value FROM user_settings')).toEqual([
        { login: 'ada', key: 'agents', value: '{}' },
      ]);
    } finally {
      await old.destroy();
      await rm(root, { recursive: true, force: true });
    }
  });
});
