import { StepStopped } from '../../../agent/run/step-stopped';
import { runInHaltScope } from '../../../core/runtime/halt-scope';
import type { CodeHost } from '../../../integrations/code-host/code-host';
import type { RunRow, Seen } from '../report/report';
import { readFailures, readNotes } from './host';

const RUNS: RunRow[] = [
  { project: 'group/demo', id: 9, status: 'failed', url: 'https://host.example/9', jobs: [] },
  { project: 'group/web', id: 4, status: 'failed', url: 'https://host.example/4', jobs: [] },
];

describe('readNotes', () => {
  it('joins the notes of each run, and a read that fails adds nothing', async () => {
    const host = {
      readRunNotes: (project: string) =>
        project === 'group/demo'
          ? Promise.resolve({ notes: 'the spending limit was reached' })
          : Promise.reject(new Error('the host is down')),
    } as unknown as CodeHost;
    expect(await readNotes(host, RUNS)).toBe('the spending limit was reached');
  });

  it('ends the notes read that a halt of the step cuts with the halt', async () => {
    const halt = new AbortController();
    const host = {
      readRunNotes: () => {
        halt.abort(new StepStopped());
        return Promise.reject(new Error('the notes read was cut'));
      },
    } as unknown as CodeHost;
    const error: unknown = await runInHaltScope(halt.signal, () => readNotes(host, RUNS)).catch(
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(StepStopped);
  });
});

describe('readFailures', () => {
  it('ends the job-trace read that a halt of the step cuts with the halt, not as an unreadable log', async () => {
    const halt = new AbortController();
    const job = { id: 7, name: 'unit', stage: 'test', status: 'failed', allowFailure: false };
    const seen: Seen[] = [
      {
        project: 'group/demo',
        id: 9,
        sha: 'abc123',
        url: 'https://host.example/9',
        status: 'failed',
        jobs: [job],
        runs: [{ id: 9, status: 'failed', url: 'https://host.example/9', jobs: [job] }],
        checks: [],
      },
    ];
    const host = {
      readJobTrace: () => {
        halt.abort(new StepStopped());
        return Promise.reject(new Error('the trace read was cut'));
      },
    } as unknown as CodeHost;
    const error: unknown = await runInHaltScope(halt.signal, () => readFailures(seen, host, ['failed'])).catch(
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(StepStopped);
  });
});
