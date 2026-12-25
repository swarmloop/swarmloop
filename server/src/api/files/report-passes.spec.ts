import { FakeClock } from '../../core/fake-clock.spec-helpers';
import { ReportPasses } from './report-passes';

const HOUR = 3600 * 1000;

describe('ReportPasses', () => {
  it('covers only the folders it was granted, until 12 hours after its last grant', () => {
    const clock = new FakeClock();
    const passes = new ReportPasses(clock);
    const id = passes.grant(undefined, 'run-1', 'check-files/1/web/0');
    expect(passes.covers(id, 'run-1', 'check-files/1/web/0')).toBe(true);
    expect(passes.covers(id, 'run-1', 'check-files/1/web/1')).toBe(false);
    expect(passes.covers(id, 'run-2', 'check-files/1/web/0')).toBe(false);
    expect(passes.covers('another', 'run-1', 'check-files/1/web/0')).toBe(false);
    expect(passes.covers(null, 'run-1', 'check-files/1/web/0')).toBe(false);

    clock.advance(11 * HOUR);
    expect(passes.grant(id, 'run-1', 'check-files/1/web/1')).toBe(id);
    clock.advance(11 * HOUR);
    expect(passes.covers(id, 'run-1', 'check-files/1/web/0')).toBe(true);
    expect(passes.covers(id, 'run-1', 'check-files/1/web/1')).toBe(true);
    clock.advance(HOUR);
    expect(passes.covers(id, 'run-1', 'check-files/1/web/0')).toBe(false);
    expect(passes.covers(id, 'run-1', 'check-files/1/web/1')).toBe(false);
  });

  it('starts a pass of its own for a browser whose pass has run out', () => {
    const clock = new FakeClock();
    const passes = new ReportPasses(clock);
    const id = passes.grant(undefined, 'run-1', 'check-files/1/web/0');
    clock.advance(13 * HOUR);
    const next = passes.grant(id, 'run-1', 'check-files/1/web/1');
    expect(next).not.toBe(id);
    expect(passes.covers(next, 'run-1', 'check-files/1/web/0')).toBe(false);
    expect(passes.covers(next, 'run-1', 'check-files/1/web/1')).toBe(true);
  });
});
