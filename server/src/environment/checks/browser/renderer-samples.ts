import type { Clock } from '../../../core/clock';
import { markedInterval } from '../../../core/output/entered-marks';
import { SAMPLE_MS } from '../../../core/runtime/awake-time';
import { rendererSampleSource, type SampleDraft } from '../../../history/visits/visit';
import { containerSampler } from '../../../sandbox/containers/container-sampler';
import type { SandboxService } from '../../../sandbox/sandbox.service';

interface RendererSampleDeps {
  sandbox: Pick<SandboxService, 'stats' | 'rendererContainer'>;
  clock: Pick<Clock, 'iso'>;
}

/**
 * The renderer's CPU is sampled while a browser check holds cores for it: one sample at once and one every SAMPLE_MS,
 * into the visit's `samples` under the source of the check command. Returns the stop, which clears the timer and drops a
 * sample that is still being taken. Outside compose there is no renderer and nothing is sampled.
 */
export async function rendererSamples(
  deps: RendererSampleDeps,
  samples: SampleDraft[],
  commandIndex: number,
): Promise<() => void> {
  const container = await deps.sandbox.rendererContainer();
  if (!container) return () => undefined;
  let stopped = false;
  const take = containerSampler(deps.sandbox, deps.clock, container, rendererSampleSource(commandIndex), (sample) => {
    if (!stopped) samples.push(sample);
  });
  take();
  const timer = markedInterval('renderer sample', take, SAMPLE_MS);
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
