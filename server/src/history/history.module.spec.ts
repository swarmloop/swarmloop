import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { SwarmloopError } from '../core/errors/swarmloop-error';
import { testEnv } from '../config/env/env.spec-helpers';
import { RunReadSubscriber } from './runs/run-read';
import { TextSubscriber } from './database/text-subscriber';
import { QuarterCommitSubscriber } from './kept-figures/quarter-commits';
import { KeptNeedsCommitSubscriber } from './stats/held-needs';
import { entities } from './entities';
import { dataFolderOf, historyDatabaseOptions } from './history.module';
import { postgresMigrations } from './migrations/postgres';

describe('historyDatabaseOptions', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'swarmloop-root-'));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('connects through the postgres driver with the pool, the entities, the migrations and the four subscribers', () => {
    const env = testEnv({
      DATABASE_HOST: 'db.example',
      DATABASE_PORT: 5433,
      DATABASE_NAME: 'history',
      DATABASE_USER: 'user',
      DATABASE_PASSWORD: 'secret',
      DATABASE_POOL: 7,
    });

    const options = historyDatabaseOptions(root, env);

    expect(options).toMatchObject({
      type: 'postgres',
      host: 'db.example',
      port: 5433,
      database: 'history',
      username: 'user',
      password: 'secret',
      extra: { max: 7 },
      entities,
      subscribers: [RunReadSubscriber, TextSubscriber, QuarterCommitSubscriber, KeptNeedsCommitSubscriber],
      synchronize: false,
      migrationsRun: true,
    });
    expect((options.migrations as { name: string }[]).map((migration) => migration.name)).toEqual(
      postgresMigrations(root).map((migration) => migration.name),
    );
    expect(dataFolderOf(options)).toBe(join(root, 'data'));
    expect(existsSync(join(root, 'data', 'swarmloop.sqlite'))).toBe(false);
  });

  it('refuses a root whose data volume is empty while host-data holds the database', () => {
    mkdirSync(join(root, 'host-data'));
    writeFileSync(join(root, 'host-data', 'swarmloop.sqlite'), '');

    expect(() => historyDatabaseOptions(root, testEnv())).toThrow(SwarmloopError);
    expect(existsSync(join(root, 'data', 'swarmloop.sqlite'))).toBe(false);
  });
});
