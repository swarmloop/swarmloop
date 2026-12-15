import type { SampleDraft } from '../../history/visits/visit';
import type { LiveHub } from '../../live/live.hub';

interface LogUsage {
  tokensIn: number;
  tokensOut: number;
  usd: number;
}

/**
 * The live view of one attempt: its samples and usage as they arrive. The attempt's output is kept in memory for its
 * result and is stored only as the events the parser settles from it; it is neither written to a file nor pushed.
 */
export class AttemptLog {
  readonly samples: SampleDraft[] = [];
  private output = '';
  private publishTimer: ReturnType<typeof setTimeout> | null = null;
  private sentSamples = 0;

  constructor(
    private readonly key: string,
    private readonly step: string,
    private readonly usage: () => LogUsage,
    private readonly live?: LiveHub,
  ) {}

  /** Tells the live view that the attempt has started: its samples start over, and it has no usage yet. */
  begin(): void {
    this.live?.changed({ kind: 'agent', key: this.key, step: this.step });
    this.live?.log({ key: this.key, step: this.step, restart: true, usage: { tokensIn: 0, tokensOut: 0, usd: 0 } });
  }

  note(chunk: string): void {
    this.output += chunk;
    if (!this.publishTimer) {
      this.publishTimer = setTimeout(() => this.publish(), 80);
      this.publishTimer.unref();
    }
  }

  addSample(sample: SampleDraft): void {
    this.samples.push(sample);
  }

  /** Sends the live view the samples taken since the last send and the usage so far, and no text. */
  publish(): void {
    this.clearTimer();
    this.live?.log({
      key: this.key,
      step: this.step,
      samples: this.samples.slice(this.sentSamples).map((sample) => ({
        at: sample.sampledAt,
        cpu: sample.cpuPercent,
        memory: sample.rssBytes,
        source: sample.source,
      })),
      usage: this.usage(),
    });
    this.sentSamples = this.samples.length;
  }

  /** Stops the pending push. */
  close(): void {
    this.clearTimer();
  }

  /** Appends the ending line, pushes the last usage and returns the attempt output. */
  finish(ending: string): string {
    this.output = appendLine(this.output, ending);
    this.publish();
    return this.output;
  }

  private clearTimer(): void {
    if (this.publishTimer) {
      clearTimeout(this.publishTimer);
      this.publishTimer = null;
    }
  }
}

function appendLine(body: string, line: string): string {
  const base = body.length === 0 || body.endsWith('\n') ? body : `${body}\n`;
  return `${base}${line}\n`;
}
