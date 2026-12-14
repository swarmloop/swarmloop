import { appendFile, mkdir, writeFile } from 'fs/promises';
import { dirname } from 'path';
import type { SampleDraft } from '../../history/visits/visit';
import type { LiveHub } from '../../live/live.hub';

export { liveLogFinished, logStillOpen } from '../../core/output/live-output';

interface LogUsage {
  tokensIn: number;
  tokensOut: number;
  usd: number;
}

/** The log file and live view of one attempt: the baseline, then output and samples as they arrive. */
export class AttemptLog {
  readonly samples: SampleDraft[] = [];
  private output = '';
  private publishTimer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;
  private writing: Promise<void> = Promise.resolve();
  /** What the file and the live view have not been given yet, and where in the log the live view is. */
  private unwritten = '';
  private unsent = '';
  private sentTo = 0;
  private sentSamples = 0;

  constructor(
    private readonly file: string,
    private readonly key: string,
    private readonly step: string,
    private readonly baseline: string,
    private readonly usage: () => LogUsage,
    private readonly live?: LiveHub,
  ) {}

  /** Starts the file with the baseline and tells the live view that the attempt has started. */
  async begin(): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true });
    await writeFile(this.file, this.baseline);
    this.sentTo = Buffer.byteLength(this.baseline);
    this.live?.changed(this.key);
    this.live?.log({
      key: this.key,
      step: this.step,
      at: 0,
      text: this.baseline,
      samples: [],
      usage: { tokensIn: 0, tokensOut: 0, usd: 0 },
    });
  }

  note(chunk: string): void {
    if (this.closed) {
      return;
    }
    this.output += chunk;
    this.unwritten += chunk;
    this.unsent += chunk;
    if (!this.publishTimer) {
      this.publishTimer = setTimeout(() => this.publish(), 80);
      this.publishTimer.unref();
    }
  }

  addSample(sample: SampleDraft): void {
    this.samples.push(sample);
  }

  /** Appends what is new to the file and sends the live view only that and the samples taken since the last send. */
  publish(): void {
    this.publishTimer = null;
    if (!this.closed) {
      this.append();
    }
    const text = this.unsent;
    this.live?.log({
      key: this.key,
      step: this.step,
      at: this.sentTo,
      text,
      samples: this.samples.slice(this.sentSamples).map((sample) => ({
        at: sample.sampledAt,
        cpu: sample.cpuPercent,
        memory: sample.rssBytes,
        source: sample.source,
      })),
      usage: this.usage(),
    });
    this.sentTo += Buffer.byteLength(text);
    this.unsent = '';
    this.sentSamples = this.samples.length;
  }

  /** Stops new writes and waits for the ones already queued. */
  async close(): Promise<void> {
    this.closed = true;
    this.clearTimer();
    await this.writing;
  }

  /** Appends the ending line, queues its write and returns the attempt output. The caller awaits close() for that write. */
  finish(ending: string): string {
    const before = this.output.length;
    this.output = appendLine(this.output, ending);
    const added = this.output.slice(before);
    this.unwritten += added;
    this.unsent += added;
    this.append();
    this.clearTimer();
    this.publish();
    return this.output;
  }

  /** Queues the characters the file has not been given yet, after the writes already queued. */
  private append(): void {
    const text = this.unwritten;
    this.unwritten = '';
    if (text !== '') {
      this.writing = this.writing.then(() => appendFile(this.file, text)).catch(() => undefined);
    }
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
