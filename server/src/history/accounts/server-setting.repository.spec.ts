import { repositoryDatabase } from '../repository.spec-helpers';
import { ServerSettingRepository } from './server-setting.repository';

describe('ServerSettingRepository', () => {
  let database: Awaited<ReturnType<typeof repositoryDatabase>>;
  let settings: ServerSettingRepository;

  beforeEach(async () => {
    database = await repositoryDatabase();
    settings = database.app.get(ServerSettingRepository);
  });

  afterEach(() => database.close());

  it('reads a missing key as null', async () => {
    expect(await settings.get('retentionDays')).toBeNull();
  });

  it('reads back a JSON value, replaces it on a second set', async () => {
    await settings.set('retentionDays', 7);
    expect(await settings.get('retentionDays')).toBe(7);
    await settings.set('retentionDays', { days: 30 });
    expect(await settings.get('retentionDays')).toEqual({ days: 30 });
  });

  it('keeps keys apart', async () => {
    await settings.set('a', 1);
    await settings.set('b', 2);
    expect(await settings.get('a')).toBe(1);
    expect(await settings.get('b')).toBe(2);
  });
});
