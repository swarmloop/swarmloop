import { EventEmitter } from 'events';
import { Injectable } from '@nestjs/common';
import type { LiveBacklog } from '../contract/backlog/chat';
import type { StepEvent } from '../contract/steps/step-events';
import type { CommandView } from '../contract/commands/command';
import { LiveLog, LiveSample, LiveUsage } from '../contract/views/live';
import { isLogPart, mergeSamples } from '../contract/views/live-parts';
import type { BacklogChange, LiveChange } from './change';
import { outsideHaltScope } from '../core/runtime/halt-scope';

/** A command that ended, with the login it belongs to. */
export interface EndedCommand {
  actor: string | null;
  view: CommandView;
}

/** The events a step stored, with their `seq`, and the key of the run they belong to. */
interface AppendedEvents {
  key: string;
  events: StepEvent[];
}

interface LivePeaks {
  cpuPeak: number;
  memPeak: number;
}

@Injectable()
export class LiveHub {
  private readonly events = new EventEmitter();
  private readonly spend = new Map<string, Map<string, LiveUsage>>();
  /** The samples of a run by step and, inside a step, by check command ('' for the step's own). */
  private readonly samples = new Map<string, Map<string, Map<string, LiveSample[]>>>();

  constructor() {
    this.events.setMaxListeners(20);
  }

  /**
   * A run changed; the change says what. The listeners run outside the halt of the step that made the change: a pass a
   * listener starts is not cut by that step's halt.
   */
  changed(change: LiveChange): void {
    outsideHaltScope(() => this.events.emit('changed', change));
  }

  log(entry: LiveLog): void {
    if (entry.usage) {
      let steps = this.spend.get(entry.key);
      if (!steps) {
        steps = new Map();
        this.spend.set(entry.key, steps);
      }
      const previous = total(steps);
      steps.set(entry.step, entry.usage);
      if (!sameSpend(previous, total(steps))) {
        this.events.emit('spend', entry.key);
      }
    }
    this.keepSamples(entry);
    this.events.emit('log', entry);
  }

  /** A part at 0, or a note that says so, starts its command's samples over; any other adds its own to those kept. */
  private keepSamples(entry: LiveLog): void {
    const restart = isLogPart(entry) ? entry.at === 0 : entry.restart === true;
    if (!restart && !entry.samples?.length) {
      return;
    }
    let steps = this.samples.get(entry.key);
    if (!steps) {
      steps = new Map();
      this.samples.set(entry.key, steps);
    }
    const before = peakOf(steps);
    let commands = steps.get(entry.step);
    if (!commands) {
      commands = new Map();
      steps.set(entry.step, commands);
    }
    const command = String(entry.command ?? '');
    const kept = restart ? [] : (commands.get(command) ?? []);
    commands.set(command, mergeSamples(kept, entry.samples ?? []));
    const after = peakOf(steps);
    if (after.cpuPeak > before.cpuPeak || after.memPeak > before.memPeak) {
      this.events.emit('spend', entry.key);
    }
  }

  appended(entry: AppendedEvents): void {
    this.events.emit('events', entry);
  }

  backlog(entry: LiveBacklog): void {
    this.events.emit('backlog', entry);
  }

  /** A command has ended: its actor's sockets get its view. */
  commandEnded(entry: EndedCommand): void {
    this.events.emit('command', entry);
  }

  /** A backlog transaction has committed; the change says what it wrote. */
  backlogChanged(change: BacklogChange): void {
    this.events.emit('backlog-changed', change);
  }

  spendOf(key: string): LiveUsage | undefined {
    const steps = this.spend.get(key);
    if (!steps || steps.size === 0) {
      return undefined;
    }
    return total(steps);
  }

  peaksOf(key: string): LivePeaks {
    return peakOf(this.samples.get(key));
  }

  samplesOf(key: string, step: string): LiveSample[] {
    const commands = this.samples.get(key)?.get(step);
    return commands ? mergeSamples([], [...commands.values()].flat()) : [];
  }

  clearSpend(key: string): void {
    this.spend.delete(key);
    this.samples.delete(key);
  }

  dropSpend(key: string, step: string): void {
    const steps = this.spend.get(key);
    if (!steps) {
      return;
    }
    const previous = total(steps);
    steps.delete(step);
    if (steps.size === 0) {
      this.spend.delete(key);
    }
    const next = this.spendOf(key) ?? { tokensIn: 0, tokensOut: 0, usd: 0 };
    if (!sameSpend(previous, next)) {
      this.events.emit('spend', key);
    }
  }

  onChanged(listener: (change: LiveChange) => void): () => void {
    this.events.on('changed', listener);
    return () => this.events.off('changed', listener);
  }

  onLog(listener: (entry: LiveLog) => void): () => void {
    this.events.on('log', listener);
    return () => this.events.off('log', listener);
  }

  onEvents(listener: (entry: AppendedEvents) => void): () => void {
    this.events.on('events', listener);
    return () => this.events.off('events', listener);
  }

  onBacklog(listener: (entry: LiveBacklog) => void): () => void {
    this.events.on('backlog', listener);
    return () => this.events.off('backlog', listener);
  }

  onCommandEnded(listener: (entry: EndedCommand) => void): () => void {
    this.events.on('command', listener);
    return () => this.events.off('command', listener);
  }

  onBacklogChanged(listener: (change: BacklogChange) => void): () => void {
    this.events.on('backlog-changed', listener);
    return () => this.events.off('backlog-changed', listener);
  }

  onSpend(listener: (key: string) => void): () => void {
    this.events.on('spend', listener);
    return () => this.events.off('spend', listener);
  }
}

function total(steps: Map<string, LiveUsage>): LiveUsage {
  let tokensIn = 0;
  let tokensOut = 0;
  let usd = 0;
  for (const row of steps.values()) {
    tokensIn += row.tokensIn;
    tokensOut += row.tokensOut;
    usd += row.usd;
  }
  return { tokensIn, tokensOut, usd };
}

function sameSpend(left: LiveUsage | undefined, right: LiveUsage): boolean {
  return (
    left !== undefined &&
    left.tokensIn === right.tokensIn &&
    left.tokensOut === right.tokensOut &&
    left.usd === right.usd
  );
}

function peakOf(steps: Map<string, Map<string, LiveSample[]>> | undefined): LivePeaks {
  let cpuPeak = 0;
  let memPeak = 0;
  if (!steps) {
    return { cpuPeak, memPeak };
  }
  for (const commands of steps.values()) {
    for (const samples of commands.values()) {
      for (const sample of samples) {
        cpuPeak = Math.max(cpuPeak, sample.cpu);
        memPeak = Math.max(memPeak, sample.memory);
      }
    }
  }
  return { cpuPeak, memPeak };
}
