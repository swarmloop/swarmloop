// Starts the clock of each test, so TestApp.settled() gives up before Jest's test timeout counts out, whichever hook
// created the app.
const { markTestStart } = require('./src/testing/settle-wait');

beforeEach(() => markTestStart());
