import type { OnModuleDestroy } from '@nestjs/common';
import { Injectable } from '@nestjs/common';
import { AppConfig } from '../../config/env/env';
import { backgroundWork } from '../../core/runtime/background-work';
import { SERVER_INSTANCE } from '../../core/runtime/server-instance';
import { RunRepository } from '../../history/runs/run.repository';
import type { PlaceGrant } from '../../steps/shared/epics/epic-places';
import { epicSource, handOverTurns, type LineEntry, type PlaceEntry, type PlaceOffer } from './place-line';

/** The states in which an epic wants no place any more. */
const ENDED_STATES: readonly (string | null)[] = ['stopped', 'failed', 'done'];

/** The sources a hand-out kept places for, with the id of that hand-out. */
export interface KeptPlaces {
  handOutId: string;
  sources: string[];
}

/** One source's ready entries in the line, and the turn they stand in. */
interface Standing {
  turn: string;
  entries: PlaceEntry[];
}

/**
 * The one keeper of the places of RUNS_PARALLEL. A backlog's tasks and an epic's parts stand in one line, and a
 * hand-out gives the free places over it, one hand-out at a time. A place it gives is kept for its source until the
 * source starts the run and releases it, so two passes that run together never get the same place.
 */
@Injectable()
export class PlaceKeeper implements OnModuleDestroy {
  private readonly work = backgroundWork.owner('PlaceKeeper');
  private readonly line = new Map<string, Standing>();
  private readonly kept = new Map<string, number>();
  private readonly listeners = new Set<(kept: KeptPlaces) => void>();
  private lastServed: string | null = null;
  private heldNow = 0;
  private freeNow: number | null = null;
  private handOuts = 0;
  private wake: (() => void) | null = null;

  constructor(
    private readonly runs: RunRepository,
    private readonly config: AppConfig,
  ) {}

  async onModuleDestroy(): Promise<void> {
    await this.work.close();
  }

  /**
   * Puts the offers in the line in place of what their sources offered before, takes back the places kept for them,
   * and hands out. Returns what each offered source holds now: its kept places and the places held on the server.
   */
  take(offers: PlaceOffer[]): Promise<Map<string, PlaceGrant>> {
    return this.work.queue(async () => {
      for (const offer of offers) {
        this.kept.delete(offer.source);
        if (offer.entries.length === 0) this.line.delete(offer.source);
        else this.line.set(offer.source, { turn: offer.turn, entries: offer.entries });
      }
      await this.serve(new Set(), new Set(offers.map((offer) => offer.source)));
      return new Map(offers.map((offer) => [offer.source, this.grantOf(offer.source)]));
    });
  }

  /** Gives back places kept for `source`, after it started its runs or when it does not use them. */
  release(source: string, places: number): Promise<void> {
    return this.work.queue(() => {
      const left = Math.max(0, (this.kept.get(source) ?? 0) - places);
      if (left === 0) this.kept.delete(source);
      else this.kept.set(source, left);
      return Promise.resolve();
    });
  }

  /**
   * The places held on the server and kept for sources, as of the last hand-out. A kept place counts only while it fits
   * the limit: a source that started its run and has not released the place yet already shows in the held count.
   */
  held(): number {
    return Math.max(this.heldNow, Math.min(this.heldNow + this.keptTotal(), this.config.env.RUNS_PARALLEL));
  }

  /**
   * The places kept for `source` and the free places, as of the last hand-out. Before any hand-out has run, as after a
   * restart, every place counts as free, so a caller with ready work asks `take` and gets the real count.
   */
  available(source: string): number {
    return (this.kept.get(source) ?? 0) + (this.freeNow ?? this.config.env.RUNS_PARALLEL);
  }

  /** True when `source` has entries in the line: a later hand-out serves them and wakes the source. */
  standing(source: string): boolean {
    return this.line.has(source);
  }

  /** Registers how the backlog scheduler's pass is woken. */
  onBacklogWake(wake: () => void): void {
    this.wake = wake;
  }

  backlogWake(): void {
    this.wake?.();
  }

  /** Registers who hears a hand-out that kept places for a source other than the one that called. */
  onKept(listener: (kept: KeptPlaces) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** The hand-out of an event: `changed` are the keys of the runs whose state, step or wait reason changed. */
  handOut(changed: ReadonlySet<string>): Promise<void> {
    return this.work.queue(() => this.serve(changed, new Set()));
  }

  private grantOf(source: string): PlaceGrant {
    return { places: this.kept.get(source) ?? 0, held: this.held() };
  }

  private keptTotal(): number {
    return [...this.kept.values()].reduce((sum, places) => sum + places, 0);
  }

  /**
   * One hand-out. A line that is empty with nothing kept and no run change sends no query and writes nothing. The hand-out
   * of a run change reads the count of held places even with an empty line, so that `held()` follows the runs that started and ended.
   */
  private async serve(changed: ReadonlySet<string>, callers: ReadonlySet<string>): Promise<void> {
    await this.dropEnded(changed);
    if (this.line.size === 0 && this.kept.size === 0 && changed.size === 0) return;
    const held = await this.runs.heldPlaces();
    const free = Math.max(0, this.config.env.RUNS_PARALLEL - held - this.keptTotal());
    const { chosen, last } = handOverTurns(this.turns(), this.lastServed, free);
    let given = 0;
    for (const [source, entries] of chosen) {
      this.keep(source, entries);
      given += entries.length;
    }
    this.lastServed = last;
    this.heldNow = held;
    this.freeNow = free - given;
    this.handOuts += 1;
    const sources = [...chosen.keys()].filter((source) => !callers.has(source));
    if (sources.length === 0) return;
    for (const listener of this.listeners) listener({ handOutId: `${SERVER_INSTANCE}-${this.handOuts}`, sources });
  }

  /** The line grouped by turn. */
  private turns(): Map<string, LineEntry[]> {
    const turns = new Map<string, LineEntry[]>();
    for (const [source, { turn, entries }] of this.line) {
      turns.set(turn, [...(turns.get(turn) ?? []), ...entries.map((entry) => ({ source, entry }))]);
    }
    return turns;
  }

  /** Keeps a place for each entry served, and takes them out of the line. */
  private keep(source: string, served: readonly PlaceEntry[]): void {
    this.kept.set(source, (this.kept.get(source) ?? 0) + served.length);
    const standing = this.line.get(source);
    if (!standing) return;
    const ids = new Set(served.map((entry) => entry.id));
    standing.entries = standing.entries.filter((entry) => !ids.has(entry.id));
    if (standing.entries.length === 0) this.line.delete(source);
  }

  /** Drops the entries and kept places of an epic whose change shows it stopped, failed or done. */
  private async dropEnded(changed: ReadonlySet<string>): Promise<void> {
    const sources = new Set([...this.line.keys(), ...this.kept.keys()]);
    const keys = [...changed].filter((key) => sources.has(epicSource(key)));
    if (keys.length === 0) return;
    for (const run of await this.runs.listByKeys(keys)) {
      if (!ENDED_STATES.includes(run.state)) continue;
      this.line.delete(epicSource(run.key));
      this.kept.delete(epicSource(run.key));
    }
  }
}
