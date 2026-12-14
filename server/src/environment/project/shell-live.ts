import type { Clock } from '../../core/clock';
import type { LiveSample } from '../../contract/views/live';
import { LIVE_CHECK_LINES } from '../../contract/views/live-parts';
import { SERVER_PAUSE_NOTE } from '../../contract/states/server-pause';
import type { SampleDraft } from '../../history/visits/visit';
import type { LiveHub } from '../../live/live.hub';

/**
 * The live view of one running command. A check command sends only the text its log file got and the samples its
 * container gave since the last send, with the place in the file where the text starts; the setup sends its last lines.
 */
export class ShellLive {
  private unsent = '';
  private sentTo = 0;
  private samples: LiveSample[] = [];
  private shownAt = 0;

  constructor(
    private readonly clock: Clock,
    private readonly live: Pick<LiveHub, 'log'> | undefined,
    private readonly where: { key: string; step: string; command?: number },
    /** The window of lines the command keeps; the setup shows its last lines. */
    private readonly lines: readonly string[],
  ) {}

  /** Text the command's log file was given. */
  written(text: string): void {
    if (this.where.command !== undefined) {
      this.unsent += text;
    }
  }

  sampled(sample: SampleDraft): void {
    this.samples.push({ at: sample.sampledAt, cpu: sample.cpuPercent, memory: sample.rssBytes, source: sample.source });
  }

  /** Sends at most once a second unless forced. */
  show(force = false): void {
    const now = this.clock.now();
    if (!force && now - this.shownAt < 1000) {
      return;
    }
    this.shownAt = now;
    const { key, step, command } = this.where;
    if (command === undefined) {
      this.live?.log({ key, step, body: `${this.lines.slice(-LIVE_CHECK_LINES).join('\n')}\n` });
      return;
    }
    const text = this.unsent;
    this.live?.log({ key, step, command, at: this.sentTo, text, samples: this.samples });
    this.sentTo += Buffer.byteLength(text);
    this.unsent = '';
    this.samples = [];
  }

  /** Shows the note that the server is paused in place of the text until the next part. */
  paused(): void {
    const { key, step, command } = this.where;
    this.live?.log({ key, step, ...(command === undefined ? {} : { command }), body: `${SERVER_PAUSE_NOTE}\n` });
  }
}
