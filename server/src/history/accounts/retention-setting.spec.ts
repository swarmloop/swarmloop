import { AppConfig } from '../../config/env/env';
import { testEnv } from '../../config/env/env.spec-helpers';
import { repositoryDatabase } from '../repository.spec-helpers';
import { RetentionSetting } from './retention-setting';
import { ServerSettingRepository } from './server-setting.repository';

describe('RetentionSetting', () => {
  let database: Awaited<ReturnType<typeof repositoryDatabase>>;
  let settings: ServerSettingRepository;

  const setting = (legacy: number | null) =>
    new RetentionSetting(settings, new AppConfig(testEnv({ LEGACY_RETAIN_DONE_DAYS: legacy })));

  beforeEach(async () => {
    database = await repositoryDatabase();
    settings = database.app.get(ServerSettingRepository);
  });

  afterEach(() => database.close());

  it('is 7 days when the environment gave nothing', async () => {
    expect(await setting(null).days()).toBe(7);
  });

  it.each([
    [3, 3],
    [7, 7],
    [30, 30],
    [0, null],
  ])('imports the old environment value %s once as %s', async (legacy, expected) => {
    expect(await setting(legacy).days()).toBe(expected);
    expect(await setting(null).days()).toBe(expected);
  });

  it('ignores another environment value and stores 7', async () => {
    expect(await setting(5).days()).toBe(7);
    expect(await setting(30).days()).toBe(7);
  });

  it('stores the import once, so a later environment value does not override it', async () => {
    expect(await setting(3).days()).toBe(3);
    expect(await setting(30).days()).toBe(3);
  });

  it('changes the stored value, also to never', async () => {
    const retention = setting(null);
    await retention.set(30);
    expect(await retention.days()).toBe(30);
    await retention.set(null);
    expect(await setting(7).days()).toBeNull();
  });
});
