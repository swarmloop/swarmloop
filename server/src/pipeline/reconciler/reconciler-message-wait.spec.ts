import { writeRunState } from '../../history/run-state';
import type { RunEntity } from '../../history/entities';
import { FakeClock } from '../../core/fake-clock.spec-helpers';
import { ReconcilerResumes } from './resumes';

const WAIT = {
  on: 'model-host',
  since: '2026-11-25T07:00:00.000Z',
  message: 'down',
  retryAt: '2026-11-25T07:08:00.000Z',
};

function run(key: string, state: 'stopped' | 'done'): RunEntity {
  const entity = { key, status: 'running' } as RunEntity;
  writeRunState(entity, { status: state, currentStep: 'implement' });
  return entity;
}

describe('ReconcilerResumes.resumeMessageHostWait', () => {
  it('reads the plan chat of a run that can hold a wait only, and takes its message once its try has come', async () => {
    const clock = new FakeClock(Date.parse('2026-11-25T07:10:00.000Z'));
    const read: string[] = [];
    const taken: string[] = [];
    const planChat = {
      pending: async (key: string) => {
        read.push(key);
        return [{ key: 'm1', wait: WAIT }];
      },
    };
    const runs = { listRuns: async () => [run('open', 'stopped'), run('ended', 'done')] };
    const resumes = new ReconcilerResumes(
      runs as never,
      {} as never,
      {} as never,
      clock,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      () => () => false,
      async () => undefined,
      undefined,
      undefined,
      planChat as never,
      async (key, outage) => void taken.push(`${key}:${outage}`),
    );

    await resumes.resumeWaits();

    expect(read).toEqual(['open']);
    expect(taken).toEqual([`open:host-m1-${WAIT.retryAt}`]);
  });

  it("takes a run's own pending stop again once its model host try has come, and not before", async () => {
    const stop = {
      key: 'stop:open:visit-1',
      role: 'planner',
      kind: 'stop',
      state: 'pending',
      at: WAIT.since,
      text: '',
      wait: WAIT,
    };
    const planChat = { pending: async () => [], read: async () => ({ entries: [stop], revisions: [] }) };
    const stopped = (now: string) => {
      const started: string[] = [];
      const resumes = new ReconcilerResumes(
        { listRuns: async () => [run('open', 'stopped')] } as never,
        {} as never,
        {} as never,
        new FakeClock(Date.parse(now)),
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        () => () => false,
        async () => undefined,
        undefined,
        undefined,
        planChat as never,
        async () => undefined,
        (key) => void started.push(key),
      );
      return { resumes, started };
    };

    const early = stopped('2026-11-25T07:05:00.000Z');
    await early.resumes.resumeWaits();
    expect(early.started).toEqual([]);

    const due = stopped('2026-11-25T07:10:00.000Z');
    await due.resumes.resumeWaits();
    expect(due.started).toEqual(['open']);
  });
});
