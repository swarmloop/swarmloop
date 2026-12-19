import { FetchFailed, HostUnavailable, type HttpCallDraft } from '../../../core/errors/swarmloop-error';
import { rerunJobs } from './rerun-jobs';

function call(url: string): HttpCallDraft {
  return { provider: 'gitlab', method: 'POST', url, statusCode: 200, durationMs: 1, error: null };
}

const runs = [
  { project: 'acme/web', id: 1 },
  { project: 'acme/api', id: 2 },
];

describe('rerunJobs', () => {
  it('re-runs each run with its own project and id and keeps their http calls', async () => {
    const asked: string[] = [];
    const host = {
      rerunFailedJobs: async (project: string, id: number) => {
        asked.push(`${project}#${id}`);
        return { httpCalls: [call(`https://ci/${id}`)] };
      },
    };
    const calls: HttpCallDraft[] = [];

    await expect(rerunJobs(host, runs, calls)).resolves.toEqual([]);

    expect(asked).toEqual(['acme/web#1', 'acme/api#2']);
    expect(calls.map((item) => item.url)).toEqual(['https://ci/1', 'https://ci/2']);
  });

  it('names a refused run with its project and goes on to the next run', async () => {
    const asked: number[] = [];
    const host = {
      rerunFailedJobs: async (_project: string, id: number) => {
        asked.push(id);
        if (id === 1) throw new Error('the run is too old');
        return { httpCalls: [] };
      },
    };

    await expect(rerunJobs(host, runs, [])).resolves.toEqual(['acme/web: the run is too old']);

    expect(asked).toEqual([1, 2]);
  });

  it('keeps the http calls of a refused re-run', async () => {
    const host = {
      rerunFailedJobs: async () => {
        throw new FetchFailed('refused', [call('https://ci/refused')]);
      },
    };
    const calls: HttpCallDraft[] = [];

    await rerunJobs(host, runs.slice(0, 1), calls);

    expect(calls.map((item) => item.url)).toEqual(['https://ci/refused']);
  });

  it('says the re-run failed when the refusal is not an error', async () => {
    const host = {
      rerunFailedJobs: async () => {
        throw 'no' as unknown as Error;
      },
    };

    await expect(rerunJobs(host, runs.slice(0, 1), [])).resolves.toEqual(['acme/web: re-run failed']);
  });

  it('rethrows a host outage', async () => {
    const outage = new HostUnavailable('github.com', 'connection refused', '2026-01-01T00:02:00.000Z');
    const host = {
      rerunFailedJobs: async () => {
        throw outage;
      },
    };

    await expect(rerunJobs(host, runs, [])).rejects.toBe(outage);
  });
});
