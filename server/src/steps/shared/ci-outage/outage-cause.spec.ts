import type { PipelineCheck, PipelineJob, PipelineRun } from '../../../integrations/code-host/code-host';
import { ciCause } from './outage-cause';

function job(status: string, failedBeforeSteps?: boolean): PipelineJob {
  return {
    id: 1,
    name: status,
    stage: '',
    status,
    allowFailure: false,
    ...(failedBeforeSteps === undefined ? {} : { failedBeforeSteps }),
  };
}

function runOf(...jobs: PipelineJob[]): PipelineRun {
  return { id: 9, status: 'failed', url: '', jobs };
}

function appCheck(status: PipelineCheck['status']): PipelineCheck {
  return {
    id: 2,
    name: 'scan',
    app: 'scanner',
    status,
    durationMs: 0,
    url: '',
    summary: '',
    annotations: [],
    workflow: false,
    counts: true,
  };
}

describe('ciCause', () => {
  it('reads a job that failed before the project steps as a CI that did not run', () => {
    expect(ciCause([runOf(job('failed', true))], [])).toBe('not-run');
  });

  it('reads a job that failed in a project step as a failure, also beside one that failed before them', () => {
    expect(ciCause([runOf(job('failed', false))], [])).toBe('failed');
    expect(ciCause([runOf(job('failed', true), job('failed', false))], [])).toBe('failed');
  });

  it('reads a failed job that the host does not place as a failure', () => {
    expect(ciCause([runOf(job('failed'))], [])).toBe('failed');
  });

  it('reads no job at all, and a failed app check, as a failure', () => {
    expect(ciCause([], [])).toBe('failed');
    expect(ciCause([runOf(job('queued'))], [appCheck('failed')])).toBe('failed');
  });

  it('reads jobs that never ran or timed out as before', () => {
    expect(ciCause([runOf(job('queued'), job('canceled'), job('startup_failure'))], [])).toBe('not-run');
    expect(ciCause([runOf(job('timed_out'))], [])).toBe('timeout');
    expect(ciCause([runOf(job('timed_out'), job('failed', true))], [])).toBe('not-run');
  });
});
