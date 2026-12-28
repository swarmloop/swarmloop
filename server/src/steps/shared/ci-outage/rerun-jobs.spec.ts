import { HostUnavailable } from '../../../core/errors/swarmloop-error';
import { runInHaltScope } from '../../../core/runtime/halt-scope';
import { StepStopped } from '../../../agent/run/step-stopped';
import { rerunJobs } from './rerun-jobs';

const runs = [
  { project: 'acme/web', id: 1 },
  { project: 'acme/api', id: 2 },
];

describe('rerunJobs', () => {
  it('re-runs each run with its own project and id ', async () => {
    const asked: string[] = [];
    const host = {
      rerunFailedJobs: async (project: string, id: number) => {
        asked.push(`${project}#${id}`);
        return { attempt: id + 1 };
      },
    };
    await expect(rerunJobs(host, runs)).resolves.toEqual({
      refused: [],
      started: [
        { project: 'acme/web', id: 1, attempt: 2 },
        { project: 'acme/api', id: 2, attempt: 3 },
      ],
    });

    expect(asked).toEqual(['acme/web#1', 'acme/api#2']);
  });

  it('names a refused run with its project and goes on to the next run', async () => {
    const asked: number[] = [];
    const host = {
      rerunFailedJobs: async (_project: string, id: number) => {
        asked.push(id);
        if (id === 1) throw new Error('the run is too old');
        return { attempt: 2 };
      },
    };

    await expect(rerunJobs(host, runs)).resolves.toEqual({
      refused: ['acme/web: the run is too old'],
      started: [{ project: 'acme/api', id: 2, attempt: 2 }],
    });

    expect(asked).toEqual([1, 2]);
  });

  it('says the re-run failed when the refusal is not an error', async () => {
    const host = {
      rerunFailedJobs: async () => {
        throw 'no' as unknown as Error;
      },
    };

    await expect(rerunJobs(host, runs.slice(0, 1))).resolves.toEqual({
      refused: ['acme/web: re-run failed'],
      started: [],
    });
  });

  it('rethrows a host outage', async () => {
    const outage = new HostUnavailable('github.com', 'connection refused', '2026-01-01T00:02:00.000Z');
    const host = {
      rerunFailedJobs: async () => {
        throw outage;
      },
    };

    await expect(rerunJobs(host, runs)).rejects.toBe(outage);
  });

  it('rethrows the halt, not a refused re-run, when the halt cut the request', async () => {
    const halt = new AbortController();
    const host = {
      rerunFailedJobs: async () => {
        halt.abort(new StepStopped());
        throw new Error('the request was cut');
      },
    };

    await expect(runInHaltScope(halt.signal, () => rerunJobs(host, runs))).rejects.toBeInstanceOf(StepStopped);
  });
});
