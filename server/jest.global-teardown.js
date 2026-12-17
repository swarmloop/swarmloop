// Jest loads this file as CommonJS, so it uses require for node built-ins.
/* eslint-disable @typescript-eslint/no-require-imports */
const { rmSync } = require('fs');
const { dirname } = require('path');

module.exports = async () => {
  const template = process.env.SWARMLOOP_TEST_DATABASE_TEMPLATE;
  if (template) rmSync(dirname(dirname(template)), { recursive: true, force: true });
  const directory = process.env.SWARMLOOP_TEST_POSTGRES_DIRECTORY;
  if (directory) {
    const { stopPostgresCluster } = require('./src/testing/postgres-server.spec-helpers');
    await stopPostgresCluster(directory);
  } else if (process.env.SWARMLOOP_TEST_POSTGRES_TEMPLATE) {
    const { dropPostgresTemplate } = require('./src/testing/postgres-database.spec-helpers');
    const { postgresSettings } = require('./src/testing/postgres-server.spec-helpers');
    await dropPostgresTemplate(postgresSettings(), process.env.SWARMLOOP_TEST_POSTGRES_TEMPLATE);
  }
};
