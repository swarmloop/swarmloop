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

/** The plan chat the pass reads: every run it is given holds the same entries, and the keys it was asked for are recorded. */
function chatOf(entries: object[], read: string[]) {
  return {
    readMany: async (runs: { key: string }[]) => {
      read.push(...runs.map((one) => one.key));
      return new Map(runs.map((one) => [one.key, { entries, revisions: [] }]));
    },
  };
}

function resumesOf(
  runs: object,
  clock: FakeClock,
  planChat: object,
  takeMessages: (key: string, outage: string) => Promise<void>,
  takeStop?: (key: string) => void,
): ReconcilerResumes {
  return new ReconcilerResumes(
    runs as never,
    {} as never,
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
    () => false,
    async () => undefined,
    {} as never,
    undefined,
    undefined,
    planChat as never,
    takeMessages,
    takeStop,
  );
}

describe('ReconcilerResumes.resumeMessageHostWait', () => {
  it('reads the plan chat of a run that can hold a wait only, and takes its message once its try has come', async () => {
    const clock = new FakeClock(Date.parse('2026-11-25T07:10:00.000Z'));
    const read: string[] = [];
    const taken: string[] = [];
    const message = { key: 'm1', role: 'person', state: 'pending', at: WAIT.since, text: '', wait: WAIT };
    const planChat = chatOf([message], read);
    const runs = { listRuns: async () => [run('open', 'stopped'), run('ended', 'done')] };
    const resumes = resumesOf(runs, clock, planChat, async (key, outage) => void taken.push(`${key}:${outage}`));

    await resumes.resumeWaits();

    expect(read).toEqual(['open']);
    expect(taken).toEqual([`open:host-m1-${WAIT.retryAt}`]);
  });

  it("does not take a run's pending message before its model host try, with nothing written since", async () => {
    const taken: string[] = [];
    const message = { key: 'm1', role: 'person', state: 'pending', at: WAIT.since, text: '', wait: WAIT };
    const resumes = resumesOf(
      { listRuns: async () => [run('open', 'stopped')] },
      new FakeClock(Date.parse('2026-11-25T07:05:00.000Z')),
      chatOf([message], []),
      async (key, outage) => void taken.push(`${key}:${outage}`),
    );

    await resumes.resumeWaits();

    expect(taken).toEqual([]);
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
    const planChat = chatOf([stop], []);
    const stopped = (now: string) => {
      const started: string[] = [];
      const resumes = resumesOf(
        { listRuns: async () => [run('open', 'stopped')] },
        new FakeClock(Date.parse(now)),
        planChat,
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
