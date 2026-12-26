import { workKeyId } from '../stats/kept-needs';
import type { WorkKey, WorkPeak } from '../stats/kept-needs';
import { isRendererSample, summarizeSamples } from './visit';
import type { SampleDraft } from './visit';

/** The peaks of the kinds of work one visit ran, from the samples noted under each key. */
export class WorkPeaks {
  private readonly noted = new Map<string, { key: WorkKey; samples: SampleDraft[] }>();

  note(key: WorkKey, sample: SampleDraft): void {
    const id = workKeyId(key);
    const entry = this.noted.get(id) ?? { key, samples: [] };
    entry.samples.push(sample);
    this.noted.set(id, entry);
  }

  /** One peak for each key that has a sample besides the renderer's; a key with none gives nothing. */
  list(): WorkPeak[] {
    return [...this.noted.values()].flatMap(({ key, samples }) => fromSamples(key, samples));
  }
}

/** The peak of the one key that ran alone, such as the agent of a visit. */
export function fromSamples(key: WorkKey, samples: SampleDraft[]): WorkPeak[] {
  if (samples.every((sample) => isRendererSample(sample.source))) return [];
  const { memPeak, cpuAvg } = summarizeSamples(samples);
  return [{ key, memPeak, cpuAvg }];
}
