import type { WorkKey } from '../stats/kept-needs';
import { rendererSampleSource } from './visit';
import type { SampleDraft } from './visit';
import { fromSamples, WorkPeaks } from './work-peaks';

const AGENT: WorkKey = { repository: 'web', kind: 'agent', name: 'implement' };
const SERVICE: WorkKey = { repository: 'web', kind: 'service', name: 'postgres' };

const sample = (cpuPercent: number, rssBytes: number, source = 'agent'): SampleDraft => ({
  sampledAt: '2026-01-01T00:00:00.000Z',
  cpuPercent,
  rssBytes,
  source,
});

describe('WorkPeaks', () => {
  it('gives each key its own peak memory and average CPU', () => {
    const peaks = new WorkPeaks();
    peaks.note(AGENT, sample(10, 100));
    peaks.note(SERVICE, sample(40, 900));
    peaks.note(AGENT, sample(30, 300));
    peaks.note(SERVICE, sample(60, 500));

    expect(peaks.list()).toEqual([
      { key: AGENT, memPeak: 300, cpuAvg: 20 },
      { key: SERVICE, memPeak: 900, cpuAvg: 50 },
    ]);
  });

  it('leaves the renderer out, and gives no entry for a key with only renderer samples', () => {
    const peaks = new WorkPeaks();
    peaks.note(AGENT, sample(10, 100));
    peaks.note(AGENT, sample(90, 9000, rendererSampleSource(0)));
    peaks.note(SERVICE, sample(90, 9000, rendererSampleSource(1)));

    expect(peaks.list()).toEqual([{ key: AGENT, memPeak: 100, cpuAvg: 10 }]);
  });

  it('gives nothing when no sample was noted', () => {
    expect(new WorkPeaks().list()).toEqual([]);
  });
});

describe('fromSamples', () => {
  it('gives the peak of the samples of one key', () => {
    expect(fromSamples(AGENT, [sample(10, 100), sample(30, 300)])).toEqual([{ key: AGENT, memPeak: 300, cpuAvg: 20 }]);
  });

  it('gives nothing for no samples', () => {
    expect(fromSamples(AGENT, [])).toEqual([]);
  });
});
