import { defineConfig } from '@playwright/test';
import { OWN_APP_URL, servesOwnApp } from './test/browser-servers';

const appHost = `http://${new URL(OWN_APP_URL).hostname}`;
const env = {
  SWARMLOOP_API_URL: `${appHost}:3922`,
  SWARMLOOP_SOCKET_URL: `${appHost}:3922`,
  SWARMLOOP_PUBLIC_URL: `${appHost}:3921`,
};

// The browser runs in the renderer container and reaches the app and the socket as host.docker.internal; the app's server
// runs on this host, where that name does not resolve, so it reaches the fixture API on the loopback.
const serverEnv = { ...env, SWARMLOOP_API_URL: 'http://127.0.0.1:3922' };

// Inside a swarmloop browser check the app and the fixture API come from `screens` and the browser from SWARMLOOP_CDP_URL
// (the shared fixture in test/renderer.spec-helpers.ts attaches to it), so the config starts nothing.
// In CI and locally it starts the fixture API and the app.
export default defineConfig({
  testDir: '.',
  testMatch: '**/*.browser.test.ts',
  // The tests of one file run across the workers too, so a long file (run-states) is not one serial tail. No test waits
  // on another: the fixture API's one shared write is keyed by a random backlog name.
  fullyParallel: true,
  // A failing test keeps its trace (without the screencast filmstrip, which costs the browser CPU) and its screenshot under
  // test-results/ (the default outputDir, which the browser check keeps); a passing one keeps neither.
  use: {
    baseURL: process.env.SWARMLOOP_APP_URL,
    screenshot: 'only-on-failure',
    trace: { mode: 'retain-on-failure', screenshots: false },
  },
  webServer: servesOwnApp(process.env.SWARMLOOP_APP_URL)
    ? [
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
      ]
    : [],
});
