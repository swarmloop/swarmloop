import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { migratedDatabase, type PostgresDatabase } from '../../testing/postgres-database.spec-helpers';
import { ServerSettingEntity } from '../accounts/server-setting.entity';
import { TextSubscriber } from './text-subscriber';

describe('TextSubscriber', () => {
  let database: PostgresDatabase;
  let dataSource: DataSource;

  beforeEach(async () => {
    database = await migratedDatabase();
    dataSource = await new DataSource({
      ...database.options,
      entities: [ServerSettingEntity],
      subscribers: [TextSubscriber],
    }).initialize();
  });

  afterEach(async () => {
    await dataSource.destroy();
    await database.close();
  });

  it('stores U+0000 of a saved text field as U+FFFD', async () => {
    const settings = dataSource.getRepository(ServerSettingEntity);
    await settings.save({ key: 'note', value: 'a\u0000b' });
    expect((await settings.findOneByOrFail({ key: 'note' })).value).toBe('a�b');
  });

  it('stores U+0000 of an updated text field as U+FFFD', async () => {
    const settings = dataSource.getRepository(ServerSettingEntity);
    await settings.save({ key: 'note', value: 'first' });
    await settings.save({ key: 'note', value: 'c\u0000d' });
    expect((await settings.findOneByOrFail({ key: 'note' })).value).toBe('c�d');
  });

  it('stores U+0000 of an upserted text field as U+FFFD', async () => {
    const settings = dataSource.getRepository(ServerSettingEntity);
    await settings.upsert({ key: 'note', value: 'e\u0000f' }, ['key']);
    expect((await settings.findOneByOrFail({ key: 'note' })).value).toBe('e�f');
  });
});
