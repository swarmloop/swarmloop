import type { OnModuleDestroy } from '@nestjs/common';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { backgroundWork } from '../../core/runtime/background-work';
import { inOperation } from '../../core/runtime/operation';
import { passRegister, type RegisteredPass } from '../../core/runtime/pass-register';
import { outsideHaltScope } from '../../core/runtime/halt-scope';
import { RunRepository } from '../../history/runs/run.repository';
import type { LiveChange } from '../../live/change';
import { LiveHub } from '../../live/live.hub';
import { SubtaskPort } from '../subtasks/port';
import { PlaceKeeper, type KeptPlaces } from './place-keeper';
import { epicKeyOf, epicSource } from './place-line';

/**
 * The columns whose change frees or takes a place: a step ended or began, a run stopped or began to wait, and a wait
 * that begins by a change of its reason (a queued start back in its planned wait, a planned task claimed as queued).
 */
const PLACE_COLUMNS: readonly string[] = ['state', 'currentStep', 'stateReason'];

/**
 * Turns the events that free a place into hand-outs, and wakes the sources a hand-out kept places for: a backlog
 * through the wake it registered, an epic through its pass. A run change that comes while a hand-out is queued folds
 * into it. No timer is used.
 */
@Injectable()
export class PlaceWakes implements OnModuleDestroy {
  private readonly logger = new Logger(PlaceWakes.name);
  private readonly work = backgroundWork.owner('PlaceWakes');
  private readonly registered: RegisteredPass;
  private readonly pending = new Set<string>();
  private queued = false;
  private readonly stops: (() => void)[] = [];

  constructor(
    private readonly keeper: PlaceKeeper,
    private readonly subtasks: SubtaskPort,
    private readonly runs: RunRepository,
    @Optional() live?: LiveHub,
  ) {
    this.registered = passRegister.register({ name: 'place hand-out', run: () => this.handOutPending() });
    if (live) this.stops.push(live.onChanged((change) => this.heard(change)));
    this.stops.push(this.keeper.onKept((kept) => this.woken(kept)));
  }

  async onModuleDestroy(): Promise<void> {
    for (const stop of this.stops) stop();
    this.registered.forget();
    await this.work.close();
  }

  private heard(change: LiveChange): void {
    if (change.kind !== 'run' || !change.columns.some((column) => PLACE_COLUMNS.includes(column))) return;
    this.pending.add(change.key);
    if (this.queued) return;
    this.queued = true;
    this.work.queue(() => this.registered.run()).catch((error: unknown) => this.warn('hand-out', error));
  }

  /** A failed hand-out is logged: the entries it did not serve stay in the line for the hand-out of the next event. */
  private async handOutPending(): Promise<void> {
    this.queued = false;
    const changed = new Set(this.pending);
    this.pending.clear();
    try {
      await this.keeper.handOut(changed);
    } catch (error) {
      this.warn('hand-out', error);
    }
  }

  /** The sources a hand-out kept places for are woken outside the halt of the step whose call made the hand-out. */
  private woken({ handOutId, sources }: KeptPlaces): void {
    outsideHaltScope(() => {
      for (const source of sources) {
        const key = epicKeyOf(source);
        if (key === null) this.keeper.backlogWake();
        else void this.wake(key, `place-${key}-${handOutId}`).catch((error: unknown) => this.warn(source, error));
      }
    });
  }

  /** Wakes the pass of one epic, as an operation of its own, so that its queries never count to the hand-out. */
  private wake(key: string, idempotencyKey: string): Promise<void> {
    return this.work.queue(() =>
      inOperation({ kind: 'status change', name: 'place wake' }, async () => {
        try {
          const epic = await this.runs.findRun(key);
          if (epic) await this.subtasks.resumeParent(epic, idempotencyKey);
        } catch (error) {
          this.warn(epicSource(key), error);
        }
      }),
    );
  }

  private warn(what: string, error: unknown): void {
    this.logger.warn(`place keeper: ${what} failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}
