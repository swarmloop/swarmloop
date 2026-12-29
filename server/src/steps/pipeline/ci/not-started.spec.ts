import { StepStopped } from '../../../agent/run/step-stopped';
import { runInHaltScope } from '../../../core/runtime/halt-scope';
import type { EventRepository } from '../../../history/documents/event.repository';
import type { CodeHost, PipelineRef } from '../../../integrations/code-host/code-host';
import type { StepContext } from '../../step-core';
import { waitForCi } from './not-started';

const REF = { project: 'group/demo', sha: 'abc123' } as unknown as PipelineRef;
const NOW = '2026-11-12T10:00:00.000Z';

describe('waitForCi', () => {
  it('ends the nudge that a halt of the step cuts with the halt, not as a request that failed', async () => {
    const halt = new AbortController();
    const ctx = {
      reread: () =>
        Promise.resolve(
          JSON.stringify([{ source: 'group/demo@abc123', since: '2026-11-12T09:40:00.000Z', nudge: null }]),
        ),
      clock: { now: () => Date.parse(NOW), iso: () => NOW },
    } as unknown as StepContext;
    const host = {
      startPipeline: () => {
        halt.abort(new StepStopped());
        return Promise.reject(new Error('the host did not answer'));
      },
    } as unknown as CodeHost;

    const error: unknown = await runInHaltScope(halt.signal, () =>
      waitForCi({ ctx, events: {} as EventRepository, host, refs: [REF], notes: [] }),
    ).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(StepStopped);
  });
});
