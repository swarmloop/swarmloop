import { HostUnavailable } from '../../../core/errors/swarmloop-error';
import { FakeClock } from '../../../core/fake-clock.spec-helpers';
import type { PipelineSnapshot } from '../../../integrations/code-host/code-host';
import { MainReruns } from './main-reruns';

function failed(...jobIds: number[]): PipelineSnapshot {
  const jobs = jobIds.map((id) => ({
    id,
    name: `job ${id}`,
    stage: '',
    status: 'failed',
    allowFailure: false,
    failedBeforeSteps: true,
  }));
  return { id: 9, status: 'failed', url: '', jobs, runs: [{ id: 9, status: 'failed', url: '', jobs }], checks: [] };
}

function failedRuns(...runIds: number[]): PipelineSnapshot {
  const runs = runIds.map((id) => ({
    id,
    status: 'failed',
    url: '',
    jobs: [
      { id: id * 10, name: `job ${id}`, stage: '', status: 'failed', allowFailure: false, failedBeforeSteps: true },
    ],
  }));
  return { id: runIds[0] ?? 0, status: 'failed', url: '', jobs: runs.flatMap((run) => run.jobs), runs, checks: [] };
}

function setup(refusedIds: number[] = []) {
  const clock = new FakeClock();
  const calls: { project: string; id: number }[] = [];
  const behaviour = { error: null as Error | null };
  const host = {
    rerunFailedJobs: async (project: string, id: number) => {
      if (behaviour.error) throw behaviour.error;
      if (refusedIds.includes(id)) throw new Error(`run ${id} is too old`);
      calls.push({ project, id });
      return { httpCalls: [] };
    },
  };
  const reruns = new MainReruns(clock);
  const read = (snapshot: PipelineSnapshot, head = 'abcdef123456') =>
    reruns.read(host, { repository: 'web', project: 'acme/web', head, snapshot });
  return { clock, calls, behaviour, read };
}

describe('MainReruns', () => {
  it('waits 60 seconds from the first sight of a failure and names the time of the re-run', async () => {
    const { calls, read, clock } = setup();

    const first = await read(failed(4));
    expect(first.state).toBe('pending');
    expect(first.note).toContain('abcdef1');
    expect(first.note).toContain('re-run 1 of 2 at 2026-01-01T00:01:00.000Z');

    clock.advance(59_000);
    expect((await read(failed(4))).state).toBe('pending');
    expect(calls).toEqual([]);
  });

  it('re-runs each failed run once after the pause, and not again for the same failure', async () => {
    const { calls, read, clock } = setup();
    await read(failed(4));
    clock.advance(60_000);

    const started = await read(failed(4));
    expect(started).toMatchObject({ state: 'pending' });
    expect(started.note).toContain('re-run 1 of 2 started');
    await read(failed(4));
    clock.advance(600_000);
    await read(failed(4));

    expect(calls).toEqual([{ project: 'acme/web', id: 9 }]);
  });

  it('waits 300 seconds for a new failure, then re-runs it', async () => {
    const { calls, read, clock } = setup();
    await read(failed(4));
    clock.advance(60_000);
    await read(failed(4));

    const next = await read(failed(5));
    expect(next.note).toContain('re-run 2 of 2 at 2026-01-01T00:06:00.000Z');
    clock.advance(299_000);
    await read(failed(5));
    expect(calls).toHaveLength(1);
    clock.advance(1_000);
    await read(failed(5));
    expect(calls).toHaveLength(2);
  });

  it('reads red with what was tried when the last re-run fails the same way', async () => {
    const { calls, read, clock } = setup();
    await read(failed(4));
    clock.advance(60_000);
    await read(failed(4));
    await read(failed(5));
    clock.advance(300_000);
    await read(failed(5));

    const last = await read(failed(6));

    expect(last.state).toBe('red');
    expect(last.note).toContain('2 of 2 re-runs were tried and each ended the same way');
    expect(calls).toHaveLength(2);
  });

  it('reads red with the refusal when the host refuses a re-run, and tries no more', async () => {
    const { calls, read, clock, behaviour } = setup();
    await read(failed(4));
    clock.advance(60_000);
    behaviour.error = new Error('the run is too old to re-run');

    const refused = await read(failed(4));
    expect(refused.state).toBe('red');
    expect(refused.note).toContain('0 of 2 re-runs were tried');
    expect(refused.note).toContain('the run is too old to re-run');
    expect(refused.note).toContain('the code host refused a re-run: acme/web: the run is too old to re-run');

    behaviour.error = null;
    expect((await read(failed(4))).state).toBe('red');
    expect(calls).toEqual([]);
  });

  it('re-runs every failed run of the head and names each refusal with its project', async () => {
    const { calls, read, clock } = setup([9, 11]);
    await read(failedRuns(9, 10, 11));
    clock.advance(60_000);

    const refused = await read(failedRuns(9, 10, 11));

    expect(refused.state).toBe('red');
    expect(calls).toEqual([{ project: 'acme/web', id: 10 }]);
    expect(refused.note).toContain(
      'the code host refused a re-run: acme/web: run 9 is too old; acme/web: run 11 is too old',
    );
  });

  it('releases the re-run when the host is down, so the next read tries it again', async () => {
    const { calls, read, clock, behaviour } = setup();
    await read(failed(4));
    clock.advance(60_000);
    behaviour.error = new HostUnavailable('github.com', 'connection refused', '2026-01-01T00:02:00.000Z');

    await expect(read(failed(4))).rejects.toBe(behaviour.error);

    behaviour.error = null;
    expect((await read(failed(4))).note).toContain('re-run 1 of 2 started');
    expect(calls).toEqual([{ project: 'acme/web', id: 9 }]);
  });

  it('starts over with a new head', async () => {
    const { calls, read, clock } = setup();
    await read(failed(4));
    clock.advance(60_000);
    await read(failed(4));
    expect(calls).toHaveLength(1);

    const next = await read(failed(7), 'fedcba654321');

    expect(next.note).toContain('re-run 1 of 2 at 2026-01-01T00:02:00.000Z');
  });
});
