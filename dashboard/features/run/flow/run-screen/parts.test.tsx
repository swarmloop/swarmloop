import { describe, expect, it } from 'vitest';
import { flowView } from '../../../../test/fixtures/fixtures';
import { replayFacts } from './parts';

describe('replayFacts', () => {
  it('stops the running step when a run that is running is replayed, also from the step that runs', () => {
    const flow = flowView({ status: 'running', currentStep: 'implement' });

    expect(replayFacts(flow, 'implement').stopsRunning).toBe(true);
    expect(replayFacts(flow, 'plan').stopsRunning).toBe(true);
  });

  it('stops nothing when the run is not running or no step is replayed', () => {
    expect(replayFacts(flowView({ status: 'failed', currentStep: 'implement' }), 'implement').stopsRunning).toBe(false);
    expect(replayFacts(flowView({ status: 'running', currentStep: 'implement' }), null).stopsRunning).toBe(false);
  });
});
