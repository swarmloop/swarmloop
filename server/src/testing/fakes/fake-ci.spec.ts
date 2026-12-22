import { FakeCi } from './fake-ci';

const SHA = 'a'.repeat(40);

describe('FakeCi', () => {
  it('fails a commit scripted to fail until a re-run is asked, then passes it', () => {
    const ci = new FakeCi();
    ci.failsUntilRerun(SHA, 'unit.test.ts failed\n');
    expect(ci.snapshot(SHA)?.status).toBe('failed');
    expect(ci.passed(SHA)).toBe(false);
    expect(ci.trace()).toBe('unit.test.ts failed\n');

    ci.rerunRequested();
    expect(ci.snapshot(SHA)?.status).toBe('success');
    expect(ci.passed(SHA)).toBe(true);
  });
});
