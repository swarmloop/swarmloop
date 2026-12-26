import type { Effort } from '../../contract/steps/effort';
import type { WorkPeak } from '../stats/kept-needs';

export interface SampleDraft {
  sampledAt: string;
  cpuPercent: number;
  rssBytes: number;
  /**
   * What was sampled: `agent`, `setup`, the index of a check command, `renderer:<index>` for the browser's renderer of a
   * check command, or `server` for the server process.
   */
  source: string;
}

const RENDERER_PREFIX = 'renderer:';

/** The source of the samples of the browser's renderer while the check command at the index holds cores for it. */
export function rendererSampleSource(commandIndex: number): string {
  return `${RENDERER_PREFIX}${commandIndex}`;
}

/** Whether a sample's source names the browser's renderer of a check command. */
export function isRendererSample(source: string | null): boolean {
  return source?.startsWith(RENDERER_PREFIX) ?? false;
}

export function sampleSelf(sampledAt: string): SampleDraft {
  return {
    sampledAt,
    cpuPercent: 0,
    rssBytes: process.memoryUsage().rss,
    source: 'server',
  };
}

export interface DocumentDraft {
  kind: string;
  fileName: string;
  body: string;
  /** Keep this record attached to its visit even when its body equals the previous record of the same kind. */
  perVisit?: boolean;
}

export interface VisitDraft {
  step: string;
  /** The runtime of the agent that ran this visit. Absent for a visit that ran no agent. */
  runtime?: string | null;
  model: string | null;
  /** The effort the agent ran with. Absent when it ran at its runtime's default. */
  effort?: Effort;
  /** Why the effort is what it is, such as `epic`. */
  effortNote?: string;
  mode: string | null;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  status: string;
  exitCode: number | null;
  killReason: string | null;
  /** The code of the reason the step ended with, when its end has one. */
  code?: string;
  tokensIn: number;
  tokensOut: number;
  usd: number;
  samples: SampleDraft[];
  /** The peak of each kind of work the visit ran (the agent, a setup, a check command, a service), kept for the starts after it. */
  workPeaks?: WorkPeak[];
  /** The rows of the call log this visit links: every call its launches wrote. */
  callIds?: number[];
  document: DocumentDraft | null;
  documents?: DocumentDraft[];
  resumed: boolean;
  /** Set when the visit closes: the gap from the end of the visit before to this visit's first event. */
  preparedMs?: number | null;
  /** Bash tool calls of the visit that changed files through a script or `sed -i`. */
  shellEdits?: number;
  /** A passed checks visit: the content tree each project (by origin) was checked at. Failed and skipped visits leave it out. */
  checkedCommits?: Record<string, string>;
}

/** The visit's CPU and memory figures. The renderer's samples are stored with the visit but are not part of them. */
export function summarizeSamples(allSamples: SampleDraft[]): {
  cpuAvg: number;
  cpuPeak: number;
  memAvg: number;
  memPeak: number;
} {
  const samples = allSamples.filter((sample) => !isRendererSample(sample.source));
  if (samples.length === 0) {
    return { cpuAvg: 0, cpuPeak: 0, memAvg: 0, memPeak: 0 };
  }
  const cpu = samples.map((sample) => sample.cpuPercent);
  const mem = samples.map((sample) => sample.rssBytes);
  const avg = (values: number[]): number => values.reduce((sum, value) => sum + value, 0) / values.length;
  return {
    cpuAvg: avg(cpu),
    cpuPeak: Math.max(...cpu),
    memAvg: Math.round(avg(mem)),
    memPeak: Math.max(...mem),
  };
}
