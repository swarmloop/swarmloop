// Jest loads this file as CommonJS, and the helpers are TypeScript that Jest's ts-jest transform loads through require.
/* eslint-disable @typescript-eslint/no-require-imports */

module.exports = async () => {
  const directory = process.env.SWARMLOOP_TEST_POSTGRES_DIRECTORY;
  if (directory) {
    const { stopPostgresCluster } = require('./src/testing/postgres-server.spec-helpers');
    await stopPostgresCluster(directory);
  } else if (process.env.SWARMLOOP_TEST_POSTGRES_TEMPLATE) {
    const { dropPostgresTemplate, dropRunDatabases } = require('./src/testing/postgres-database.spec-helpers');
    const { postgresSettings } = require('./src/testing/postgres-server.spec-helpers');
    await dropRunDatabases(postgresSettings(), process.env.SWARMLOOP_TEST_POSTGRES_RUN);
    await dropPostgresTemplate(postgresSettings(), process.env.SWARMLOOP_TEST_POSTGRES_TEMPLATE);
  }
};
