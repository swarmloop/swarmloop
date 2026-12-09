import { type PhaseTimes, timed } from '../../core/output/phase-times';
import type { AgentCallRepository } from '../../history/agent-calls/agent-call.repository';
import type { EventRepository } from '../../history/documents/event.repository';
import type { LiveHub } from '../../live/live.hub';
import { isReturn } from '../stats/counting';

/** What one run spent and how many times a step of it was returned. */
export interface RunFigures {
  usd: number;
  returns: number;
}

/**
 * The cost and the returns of runs, read from the agent call log and the loop log. `kept` holds the figures of the
 * runs it was last asked for until a change or a spend of that run is heard, so a finished item's figures are read
 * once and not again by each later live update. `fresh` reads every key and keeps nothing.
 */
export class KeptFigures {
  private readonly held = new Map<string, RunFigures>();
  /** The keys heard while a read was in flight: what that read answered is not stored for them. */
  private readonly heard = new Set<string>();
  private reads = 0;
  private stop: (() => void) | undefined;

  constructor(
    private readonly calls: AgentCallRepository,
    private readonly events: EventRepository,
    private readonly live?: LiveHub,
  ) {}

  /**
   * The figures of each key, read only for the keys not held. Afterwards only these keys are held. With no live hub
   * nothing tells when a run changes, so nothing is held and every key is read.
   */
  async kept(keys: string[], phases?: PhaseTimes): Promise<Map<string, RunFigures>> {
    if (this.live === undefined) return this.fresh(keys, phases);
    this.stop ??= this.hear(this.live);
    const wanted = new Set(keys);
    for (const key of [...this.held.keys()]) {
      if (!wanted.has(key)) this.held.delete(key);
    }
    const answer = new Map(this.held);
    const missing = [...wanted].filter((key) => !this.held.has(key));
    if (missing.length === 0) return answer;
    this.reads += 1;
    try {
      for (const [key, figures] of await this.read(missing, phases)) {
        answer.set(key, figures);
        if (!this.heard.has(key)) this.held.set(key, figures);
      }
    } finally {
      this.reads -= 1;
      if (this.reads === 0) this.heard.clear();
    }
    return answer;
  }

  /** The figures of each key, read now. Nothing is kept. */
  fresh(keys: string[], phases?: PhaseTimes): Promise<Map<string, RunFigures>> {
    return this.read([...new Set(keys)], phases);
  }

  /** Stops hearing the runs. */
  close(): void {
    this.stop?.();
    this.stop = undefined;
  }

  private hear(live: LiveHub): () => void {
    const forget = (key: string) => {
      this.held.delete(key);
      if (this.reads > 0) this.heard.add(key);
    };
    const stops = [live.onChanged(forget), live.onSpend(forget)];
    return () => stops.forEach((stop) => stop());
  }

  private async read(keys: string[], phases?: PhaseTimes): Promise<Map<string, RunFigures>> {
    const spend = await timed(phases, 'done lately spend', () => this.calls.spendOfRuns(keys));
    const loops = await timed(phases, 'done lately returns', () => this.events.loopsOfRuns(keys));
    const returns = new Map<string, number>();
    for (const loop of loops.filter(isReturn)) {
      returns.set(loop.runKey, (returns.get(loop.runKey) ?? 0) + 1);
    }
    return new Map(keys.map((key) => [key, { usd: spend.get(key) ?? 0, returns: returns.get(key) ?? 0 }]));
  }
}
