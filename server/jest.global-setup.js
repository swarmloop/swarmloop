// Jest loads this file as CommonJS, and the helper is TypeScript that Jest's ts-jest transform loads through require.
/* eslint-disable @typescript-eslint/no-require-imports */
const { mkdtempSync } = require('fs');
const { tmpdir } = require('os');
const { join } = require('path');

// Sets gc.auto=0 and maintenance.auto=false through the GIT_CONFIG_COUNT/KEY/VALUE env, so the `maintenance run --auto`
// child that git starts after a commit, merge, rebase, fetch or push is skipped. A spec never reads its result. Every
// worker inherits this env, so every git a spec starts skips it. Two of the four flow specs measured showed 16 and 23
// upkeep processes out of about 500 git processes.
function turnOffGitUpkeep() {
  const first = Number(process.env.GIT_CONFIG_COUNT) || 0;
  const entries = [
    ['gc.auto', '0'],
    ['maintenance.auto', 'false'],
  ];
  entries.forEach(([key, value], index) => {
    process.env[`GIT_CONFIG_KEY_${first + index}`] = key;
    process.env[`GIT_CONFIG_VALUE_${first + index}`] = value;
  });
  process.env.GIT_CONFIG_COUNT = String(first + entries.length);
}

async function stopPostgres() {
  const directory = process.env.SWARMLOOP_TEST_POSTGRES_DIRECTORY;
  if (!directory) return;
  const { stopPostgresCluster } = require('./src/testing/postgres-server.spec-helpers');
  await stopPostgresCluster(directory);
}

module.exports = async () => {
  turnOffGitUpkeep();
  const { buildMigratedDatabase } = require('./src/testing/migrated-database.spec-helpers');
  const directory = mkdtempSync(join(tmpdir(), 'swarmloop-test-db-'));
  process.env.SWARMLOOP_TEST_DATABASE_TEMPLATE = await buildMigratedDatabase(directory);
  await startPostgres();
};

// Uses the server DATABASE_HOST names, else starts a private cluster; the workers inherit what is set here.
async function startPostgres() {
  const { startPostgresServer } = require('./src/testing/postgres-server.spec-helpers');
  const { buildPostgresTemplate } = require('./src/testing/postgres-database.spec-helpers');
  const server = await startPostgresServer();
  const { host, port, user, password } = server.settings;
  Object.assign(process.env, {
    DATABASE_HOST: host,
    DATABASE_PORT: String(port),
    DATABASE_USER: user,
    DATABASE_PASSWORD: password,
  });
  if (server.directory) process.env.SWARMLOOP_TEST_POSTGRES_DIRECTORY = server.directory;
  try {
    process.env.SWARMLOOP_TEST_POSTGRES_TEMPLATE = await buildPostgresTemplate(server.settings);
  } catch (error) {
    await stopPostgres();
    throw error;
  }
}
