import type { OnModuleDestroy } from '@nestjs/common';
import { Injectable, Optional } from '@nestjs/common';
import { AppConfig } from '../../config/env/env';
import { backgroundWork } from '../../core/runtime/background-work';
import { SERVER_INSTANCE } from '../../core/runtime/server-instance';
import { RunRepository } from '../../history/runs/run.repository';
import type { PlaceHolder } from '../../history/runs/run-state-sql';
import { SandboxService } from '../../sandbox/sandbox.service';
import { betweenPasses } from '../../steps/shared/epics/epic-between-passes';
import type { PlaceGrant } from '../../steps/shared/epics/epic-places';
import { epicKeyOf, handOverTurns, orderEntries, type LineEntry, type PlaceEntry, type PlaceOffer } from './place-line';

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
 * The one keeper of the places of RUNS_PARALLEL, or of half of Docker's CPUs (at least 1) when it is empty. A backlog's tasks and an epic's parts stand in one line, and a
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
  /** The runs that held a place at the last hand-out. */
  private holders: PlaceHolder[] = [];
  private freeNow: number | null = null;
  private handOuts = 0;
  private wake: (() => void) | null = null;
  private drivenKeys: () => readonly string[] = () => [];

  constructor(
    private readonly runs: RunRepository,
    private readonly config: AppConfig,
    @Optional() private readonly sandbox?: SandboxService,
  ) {}

  async onModuleDestroy(): Promise<void> {
    await this.work.close();
  }

  /**
   * Puts the offers in the line in place of what their sources offered before, and hands out. The places already kept
   * for an offering source stay kept for it, for the first of its entries, and the hand-out gives only the free places
   * beyond them. Returns what each offered source holds now: its kept places and the places held on the server.
   */
  take(offers: PlaceOffer[]): Promise<Map<string, PlaceGrant>> {
    return this.work.queue(async () => {
      for (const offer of offers) this.offered(offer);
      await this.serve(new Set(), new Set(offers.map((offer) => offer.source)));
      return new Map(offers.map((offer) => [offer.source, this.grantOf(offer.source)]));
    });
  }

  /** Stands the offer's entries in the line, less the first ones that the places kept for its source are for. */
  private offered({ source, turn, entries }: PlaceOffer): void {
    const ordered = orderEntries(entries);
    const kept = Math.min(this.kept.get(source) ?? 0, ordered.length);
    if (kept === 0) this.kept.delete(source);
    else this.kept.set(source, kept);
    if (ordered.length === kept) this.line.delete(source);
    else this.line.set(source, { turn, entries: ordered.slice(kept) });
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

  /** The runs that may work at once: RUNS_PARALLEL, else half of Docker's CPUs, at least 1, and 1 until Docker has answered. */
  limit(): number {
    const machine = this.sandbox?.knownMachine();
    return this.config.env.RUNS_PARALLEL ?? (machine ? Math.max(1, Math.floor(machine.cpus / 2)) : 1);
  }

  /**
   * The places held on the server and kept for sources, as of the last hand-out. A kept place counts only while it fits
   * the limit: a source that started its run and has not released the place yet already shows in the held count.
   */
  held(): number {
    const held = this.holders.length;
    return Math.max(held, Math.min(held + this.keptTotal(), this.limit()));
  }

  /**
   * The places a piece of work may use: the limit less the places held by runs outside `ownRunIds`, at least 1. A holder
   * is inside when its id or the id of the run it is a part of is in `ownRunIds`, so an epic's own run and its parts
   * are inside, and so are a milestone's task runs and their parts. As of the last hand-out.
   */
  usable(ownRunIds: ReadonlySet<number>): number {
    const outside = this.holders.filter(
      ({ id, parentRunId }) => !ownRunIds.has(id) && (parentRunId === null || !ownRunIds.has(parentRunId)),
    );
    return Math.max(1, this.limit() - outside.length);
  }

  /**
   * The places kept for `source` and the free places, as of the last hand-out. Before any hand-out has run, as after a
   * restart, every place counts as free, so a caller with ready work asks `take` and gets the real count.
   */
  available(source: string): number {
    return (this.kept.get(source) ?? 0) + (this.freeNow ?? this.limit());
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

  /** Registers the keys of the runs this server drives: each keeps its place between its steps, as the count reads it. */
  drivenBy(source: () => readonly string[]): void {
    this.drivenKeys = source;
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
   * of a run change reads the held places even with an empty line, so that `held()` and `usable()` follow the runs that started and ended.
   * An epic whose pass is not due is skipped: no place is kept for a pass that a wake would not start.
   */
  private async serve(changed: ReadonlySet<string>, callers: ReadonlySet<string>): Promise<void> {
    const asleep = await this.settleEpics(callers);
    if (this.line.size === 0 && this.kept.size === 0 && changed.size === 0) return;
    const holders = await this.runs.heldPlaces(this.drivenKeys());
    const free = Math.max(0, this.limit() - holders.length - this.keptTotal());
    const { chosen, last } = handOverTurns(this.turns(asleep), this.lastServed, free);
    let given = 0;
    for (const [source, entries] of chosen) {
      this.keep(source, entries);
      given += entries.length;
    }
    this.lastServed = last;
    this.holders = holders;
    this.freeNow = free - given;
    this.handOuts += 1;
    const sources = [...chosen.keys()].filter((source) => !callers.has(source));
    if (sources.length === 0) return;
    for (const listener of this.listeners) listener({ handOutId: `${SERVER_INSTANCE}-${this.handOuts}`, sources });
  }

  /** The line grouped by turn, without the sources in `asleep`. */
  private turns(asleep: ReadonlySet<string>): Map<string, LineEntry[]> {
    const turns = new Map<string, LineEntry[]>();
    for (const [source, { turn, entries }] of this.line) {
      if (asleep.has(source)) continue;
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

  /**
   * Reads, in one query, the epics that stand in the line or hold kept places and are not callers. Drops the entries and
   * kept places of an epic that is gone, stopped, failed or done. Returns the sources of the epics whose pass is not
   * due (it runs, or waits on a person): a wake would not start their pass, so they are given no place.
   */
  private async settleEpics(callers: ReadonlySet<string>): Promise<Set<string>> {
    const sources = [...new Set([...this.line.keys(), ...this.kept.keys()])].filter(
      (source) => epicKeyOf(source) !== null && !callers.has(source),
    );
    const asleep = new Set<string>();
    if (sources.length === 0) return asleep;
    const rows = new Map(
      (await this.runs.listByKeys(sources.map((source) => epicKeyOf(source) ?? ''))).map((run) => [run.key, run]),
    );
    for (const source of sources) {
      const run = rows.get(epicKeyOf(source) ?? '');
      if (!run || ENDED_STATES.includes(run.state)) {
        this.line.delete(source);
        this.kept.delete(source);
      } else if (!betweenPasses(run)) asleep.add(source);
    }
    return asleep;
  }
}
