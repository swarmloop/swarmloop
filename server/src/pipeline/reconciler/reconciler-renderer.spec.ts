import 'reflect-metadata';
import { ERROR_CODES } from '../../contract/reasons/error-codes';
import { REASON } from '../../contract/states/run-state';
import { storedState } from '../../history/run-state';
import { reconcilerWorld } from '../../testing/faults/outside-waits.spec-helpers';
import { RENDERER_WAIT_LIMIT_MS } from './renderer-wait';

const MINUTE = 60_000;

describe('a run that waits on a renderer that does not answer', () => {
  let down: string | null;
  const renderer = { stillDown: async () => down };

  async function renderWait() {
    const world = await reconcilerWorld(renderer);
    world.outside.docker = true;
    const reason = {
      code: ERROR_CODES.DOCKER_UNAVAILABLE,
      message: 'the renderer did not answer: connection refused; next try at later',
      retryAt: new Date(world.db.clock.now() + MINUTE).toISOString(),
    };
    const run = await world.waiting('R-1', { status: 'waiting', reason });
    return { world, run };
  }

  beforeEach(() => {
    down = 'connection refused';
  });

  it('starts nothing while docker answers and the renderer does not, and keeps the renderer words and its next try', async () => {
    const { world, run } = await renderWait();
    try {
      world.db.clock.advance(MINUTE);
      await world.reconciler.resumeWaits();
      expect(world.accepted).toEqual([]);
      const reason = storedState((await world.runs.findRun(run.key))!).reason;
      expect(reason?.code).toBe(ERROR_CODES.DOCKER_UNAVAILABLE);
      expect(reason?.message).toBe(`the renderer did not answer: connection refused; next try at ${reason?.retryAt}`);
      expect(Date.parse(reason!.retryAt!)).toBeGreaterThan(world.db.clock.now());
    } finally {
      await world.db.close();
    }
  });

  it('leaves a plain docker wait alone: it resumes once docker answers while the renderer is down', async () => {
    const world = await reconcilerWorld(renderer);
    try {
      world.outside.docker = true;
      const reason = {
        code: ERROR_CODES.DOCKER_UNAVAILABLE,
        message: 'docker did not answer; next try at later',
        retryAt: new Date(world.db.clock.now() + MINUTE).toISOString(),
      };
      await world.waiting('D-1', { status: 'waiting', reason });
      world.db.clock.advance(RENDERER_WAIT_LIMIT_MS + MINUTE);
      await world.reconciler.resumeWaits();
      expect(world.accepted).toHaveLength(1);
    } finally {
      await world.db.close();
    }
  });

  it('goes on once the renderer answers', async () => {
    const { world } = await renderWait();
    try {
      await world.reconciler.resumeWaits();
      expect(world.accepted).toEqual([]);
      down = null;
      await world.reconciler.resumeWaits();
      expect(world.accepted).toHaveLength(1);
    } finally {
      await world.db.close();
    }
  });

  it('asks a person, saying what was tried, when the wait has lasted the limit', async () => {
    const { world, run } = await renderWait();
    try {
      world.db.clock.advance(RENDERER_WAIT_LIMIT_MS - MINUTE);
      await world.reconciler.resumeWaits();
      expect(storedState((await world.runs.findRun(run.key))!).reason?.code).toBe(ERROR_CODES.DOCKER_UNAVAILABLE);
      world.db.clock.advance(MINUTE);
      await world.reconciler.resumeWaits();
      const asked = storedState((await world.runs.findRun(run.key))!);
      expect(asked.state).toBe('waiting');
      expect(asked.reason?.code).toBe(REASON.stalled);
      expect(asked.reason?.message).toContain('did not answer for 60 minutes');
      expect(asked.reason?.message).toContain('connection refused');
      await world.reconciler.resumeWaits();
      expect(world.accepted).toEqual([]);
    } finally {
      await world.db.close();
    }
  });
});
