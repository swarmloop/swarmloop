import type { PipelineCheck } from '../../integrations/code-host/code-host';
import { FakeCi } from './fake-ci';

const SHA = 'a'.repeat(40);

describe('FakeCi', () => {
  it('fails a commit scripted to fail until a re-run is asked, then passes it', () => {
    const ci = new FakeCi();
    ci.failsUntilRerun(SHA, 'unit.test.ts failed\n');
    expect(ci.snapshot(SHA)?.status).toBe('failed');
    expect(ci.snapshot(SHA)?.runs[0]?.attempt).toBe(1);
    expect(ci.passed(SHA)).toBe(false);
    expect(ci.trace()).toBe('unit.test.ts failed\n');

    expect(ci.rerunRequested()).toBe(2);
    expect(ci.snapshot(SHA)?.status).toBe('success');
    expect(ci.snapshot(SHA)?.runs[0]?.attempt).toBe(2);
    expect(ci.passed(SHA)).toBe(true);
  });

  it('lists the checks scripted for a commit on every kind of snapshot, and none for another commit', () => {
    const other = 'b'.repeat(40);
    const check: PipelineCheck = {
      id: 5,
      name: 'unit',
      app: 'GitLab CI',
      status: 'success',
      durationMs: 60000,
      url: '',
      summary: '',
      annotations: [],
      workflow: true,
      counts: true,
      jobId: 5,
    };
    const ci = new FakeCi();
    ci.pass(SHA);
    ci.pass(other);
    ci.scriptChecks(SHA, [check]);
    expect(ci.snapshot(SHA)?.checks).toEqual([check]);
    expect(ci.snapshot(other)?.checks).toEqual([]);
    ci.fail(SHA, 'log');
    expect(ci.snapshot(SHA)?.checks).toEqual([check]);
    ci.timedOut(SHA);
    expect(ci.snapshot(SHA)?.checks).toEqual([check]);
    ci.queued(SHA);
    expect(ci.snapshot(SHA)?.checks).toEqual([check]);
  });
});
