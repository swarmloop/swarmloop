// Starts the clock of each test, so TestApp.settled() gives up before Jest's test timeout counts out, whichever hook
// created the app.
// Jest loads this file as CommonJS, and the helper is TypeScript that Jest's ts-jest transform loads through require.
/* eslint-disable @typescript-eslint/no-require-imports */
const { markTestStart } = require('./src/testing/settle-wait');

beforeEach(() => markTestStart());
