import { defineConfig } from '@playwright/test';

const appHost = 'http://host.docker.internal';
const env = {
  SWARMLOOP_API_URL: `${appHost}:3922`,
  SWARMLOOP_SOCKET_URL: `${appHost}:3922`,
  SWARMLOOP_PUBLIC_URL: `${appHost}:3921`,
};

// The browser runs in the renderer container and reaches the app and the socket as host.docker.internal; the app's server
// runs on this host, where that name does not resolve, so it reaches the fixture API on the loopback.
const serverEnv = { ...env, SWARMLOOP_API_URL: 'http://127.0.0.1:3922' };

export default defineConfig({
  testDir: '.',
  testMatch: '**/*.browser.test.ts',
  use: { baseURL: process.env.SWARMLOOP_APP_URL },
  webServer: [
    {
      command: 'node --experimental-strip-types test/fixture-api.ts 3922 0.0.0.0',
      port: 3922,
      env,
    },
    {
      command: 'npx next start -p 3921',
      url: 'http://127.0.0.1:3921',
      env: serverEnv,
    },
  ],
});
