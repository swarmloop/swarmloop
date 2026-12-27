import 'reflect-metadata';
import { createTestApp } from './test-app';

describe('a restarted test app', () => {
  it('boots at the instant the app it replaces stood at, not at the start of its own clock', async () => {
    const app = await createTestApp();
    app.clock.advance(60 * 60_000);
    const instant = app.clock.now();

    const restarted = await app.restart();
    try {
      expect(restarted.clock.now()).toBe(instant);
    } finally {
      await restarted.close();
    }
  });
});
