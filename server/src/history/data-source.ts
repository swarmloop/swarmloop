import { applySettings, assertSettings, readSettings } from '../config/env/load-env';
import { databasePassword } from '../config/env/database-password';
import { rawEnv } from '../config/env/process-env';
import { resolveRepoRoot } from '../config/env/repo-root';
import { GuardedDataSource } from './database/startup/guarded-data-source';
import { dataFolderOf, historyDatabaseOptions } from './history.module';

// Load before migration options read raw settings, just as the server does.
const settings = readSettings();
const error = assertSettings(settings);
if (error) throw new Error(error);
applySettings(settings);

const env = rawEnv();
const options = historyDatabaseOptions(resolveRepoRoot(env.SWARMLOOP_ROOT, __dirname), {
  DATABASE_HOST: env.DATABASE_HOST ?? '',
  DATABASE_PORT: Number(env.DATABASE_PORT),
  DATABASE_NAME: env.DATABASE_NAME ?? '',
  DATABASE_USER: env.DATABASE_USER ?? '',
  DATABASE_PASSWORD: databasePassword(env.DATABASE_PASSWORD, env.DATABASE_PASSWORD_FILE),
  DATABASE_POOL: Number(env.DATABASE_POOL),
});

export const dataSource = new GuardedDataSource(options, dataFolderOf(options));
