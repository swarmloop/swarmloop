import type { RunStop } from '../../../agent/run/stop';
import type { AppConfig } from '../../../config/env/env';
import type { Clock } from '../../../core/clock';
import { haltReason, untilHalted } from '../../../core/errors/halted-runs';
import { ServerClosing } from '../../../core/errors/server-closing';
import { delay } from '../../../core/runtime/delay';
import { nextTryAt } from '../../../contract/states/waits';
import type { DocumentRepository } from '../../../history/documents/document.repository';
import type { RunEntity } from '../../../history/entities';
import type { RunRepository } from '../../../history/runs/run.repository';
import type { VisitRepository } from '../../../history/visits/visit.repository';
import type { SandboxService } from '../../../sandbox/sandbox.service';
import { closeStopped } from '../../commands/halting/stop-close';
import { STOP_CLEANUP } from '../../commands/halting/stopped-cleanup';
import { stoppedReason } from '../../../steps/step-error-end';
import type { RunDrives } from './drives';
import type { Hold, RunHolds } from './holds';

/** The commands that interrupt a step and then do their work once its drive has left. */
export type InterruptCommand = 'replay' | 'remove' | 'skip' | 'resume';

export type Interrupted = { kind: 'left'; hold: Hold } | { kind: 'stopped' };

/** How long a Stop waits for the drive to leave before it stores the run stopped on its own. */
const STOP_WAIT_MS = 20_000;

/** The reason a Stop wakes an interrupt with: its waits end and it resolves stopped. */
const WOKEN = new Error('a Stop woke the interrupt');

interface StepWait {
  readonly step: string;
  /** The next try of a Docker that did not answer, while it does not. */
  retryAt?: string;
}

interface Waiter {
  readonly command: InterruptCommand;
  readonly abort: AbortController;
  /** Set while the interrupt stops the step's containers and waits for its drive to leave. */
  stepWait: StepWait | null;
}

/**
 * Interrupts a running step. An interrupt waits until the drive of the run has left, then takes the run's hold; it stores
 * nothing. Only a Stop (`stopRunning`) stores a run stopped, and it waits for the drive at most 20 s.
 */
export class RunningInterrupt {
  private readonly waiters = new Map<string, Set<Waiter>>();
  /** The Stops of each key that are still at work: an interrupt waits for them, so their last write lands first. */
  private readonly stops = new Map<string, Set<Promise<void>>>();
  private closed = false;

  constructor(
    private readonly runs: RunRepository,
    private readonly documents: DocumentRepository,
    private readonly visits: VisitRepository,
    private readonly clock: Clock,
    private readonly sandbox: SandboxService,
    private readonly config: AppConfig,
    private readonly runStop: RunStop,
    private readonly drives: RunDrives,
    private readonly holds: RunHolds,
  ) {}

  /** Resolves `left` with the run's hold once its drive has left, or `stopped` when a Stop overtakes the wait. */
  async interrupt(key: string, options: { command: InterruptCommand }): Promise<Interrupted> {
    if (this.closed) throw new ServerClosing();
    const waiter: Waiter = { command: options.command, abort: new AbortController(), stepWait: null };
    this.register(key, waiter);
    try {
      return await this.leaveAndTake(key, waiter);
    } catch (error) {
      if (error === WOKEN) return { kind: 'stopped' };
      throw error;
    } finally {
      this.unregister(key, waiter);
      if (waiter.stepWait) this.setWait(key, waiter, null);
    }
  }

  private async leaveAndTake(key: string, waiter: Waiter): Promise<Interrupted> {
    const { signal } = waiter.abort;
    for (;;) {
      await this.untilFree(key, signal);
      const run = await this.runs.findRun(key);
      if (this.holds.held(key) || this.stops.has(key)) continue;
      if (!this.drives.claimed(key) && run?.status !== 'running') return this.take(key, signal);
      const wait: StepWait = { step: run?.currentStep ?? '' };
      this.setWait(key, waiter, wait);
      this.runStop.halt(key);
      await this.stopUntilAnswered(key, wait, signal);
      await untilHalted(this.drives.left(key), signal);
      // The driver may have started a container before it saw the halt: list again now that it has left.
      await this.stopUntilAnswered(key, wait, signal);
      this.setWait(key, waiter, null);
      if (!this.drives.claimed(key)) this.runStop.clear(key);
      // A hold another interrupt took while this one waited is released first: the check and the take are one step.
      await this.untilFree(key, signal);
      return this.take(key, signal);
    }
  }

  /** Waits while the key is held or a Stop of it is still at work; a Stop that wakes the waiter ends the wait as stopped. */
  private async untilFree(key: string, signal: AbortSignal): Promise<void> {
    while (this.holds.held(key) || this.stops.has(key)) {
      const stopping = [...(this.stops.get(key) ?? [])];
      await untilHalted(Promise.all([this.holds.released(key), ...stopping]), signal);
    }
  }

  /** Runs a Stop's work for the key; an interrupt that comes meanwhile waits until the work has ended. */
  async whileStopping<T>(key: string, work: () => Promise<T>): Promise<T> {
    let finish: () => void = () => undefined;
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const set = this.stops.get(key) ?? new Set<Promise<void>>();
    set.add(pending);
    this.stops.set(key, set);
    try {
      return await work();
    } finally {
      finish();
      set.delete(pending);
      if (set.size === 0) this.stops.delete(key);
    }
  }

  /** Stops the step's containers; while Docker does not answer, it waits for its next try and shows the time. */
  private async stopUntilAnswered(key: string, wait: StepWait, signal: AbortSignal): Promise<void> {
    const { RECONCILE_MS, STOP_GRACE_S } = this.config.env;
    while ((await this.sandbox.stopRun(key, wait.step, STOP_GRACE_S)) === 'unknown') {
      this.setRetryAt(key, wait, nextTryAt(this.clock.now(), RECONCILE_MS));
      await delay(RECONCILE_MS, signal);
    }
    this.setRetryAt(key, wait, undefined);
  }

  /** Sets or clears the wait a waiter shows, and tells the dashboard: `leaving` reads it, the row does not hold it. */
  private setWait(key: string, waiter: Waiter, wait: StepWait | null): void {
    waiter.stepWait = wait;
    this.runs.notify(key, ['stateReason']);
  }

  /** Sets the next try of a Docker that does not answer; a try that computes the same time tells nobody. */
  private setRetryAt(key: string, wait: StepWait, retryAt: string | undefined): void {
    if (wait.retryAt === retryAt) return;
    wait.retryAt = retryAt;
    this.runs.notify(key, ['stateReason']);
  }

  private take(key: string, signal: AbortSignal): Interrupted {
    if (signal.aborted) throw haltReason(signal);
    return { kind: 'left', hold: this.holds.take(key) };
  }

  /**
   * The Stop's interrupt: halts with who asked, stops the containers and waits for the drive to leave, at most 20 s.
   * Returns null when the drive left and the run was not left stopped by a silent Docker.
   */
  async stopRunning(key: string, run: RunEntity, stop: { by?: string }): Promise<{ kind: 'stopped' } | null> {
    if (!this.drives.claimed(key) && run.status !== 'running' && !this.runStop.halted(key)) {
      return null;
    }
    this.runStop.halt(key, stop);
    const first = await this.stopContainers(key, run);
    const idle = await this.untilLeft(key);
    // The driver may have started a container before it saw the intent: list again now that it has left.
    const silent = first === 'unknown' || (idle && (await this.stopContainers(key, run)) === 'unknown');
    if (idle && !silent) return null;
    return this.closeUnconfirmed(key, run, silent, stop.by);
  }

  private stopContainers(key: string, run: RunEntity): Promise<'gone' | 'unknown'> {
    return this.sandbox.stopRun(key, run.currentStep, this.config.env.STOP_GRACE_S);
  }

  /** Resolves true when the drive leaves, false when the 20 s pass first; the timer is cleared when the drive leaves. */
  private async untilLeft(key: string): Promise<boolean> {
    const expiry = new AbortController();
    const expired = delay(STOP_WAIT_MS, expiry.signal).then(
      () => false,
      () => false,
    );
    const left = this.drives.left(key).then(() => true);
    try {
      return await Promise.race([left, expired]);
    } finally {
      expiry.abort();
    }
  }

  /**
   * Docker did not answer or the driver has not left: the attempt closes as a killed visit and the run is stored
   * STOPPED. A Docker that did not answer leaves a stop_cleanup document, which the reconciler works off.
   */
  private async closeUnconfirmed(
    key: string,
    run: RunEntity,
    silent: boolean,
    by?: string,
  ): Promise<{ kind: 'stopped' } | null> {
    if (silent) await this.documents.putDocument(run, STOP_CLEANUP, run.currentStep);
    const fresh = await this.runs.findRun(key);
    if (fresh?.status !== 'running') return null;
    await closeStopped(this.visits, this.clock, fresh, by);
    return { kind: 'stopped' };
  }

  /**
   * A Stop overtakes an interrupt still waiting on its step while no drive is left: Docker is not confirmed, so the step's
   * cleanup document is written for the reconciler, and an attempt still running closes as killed with the Stop's words.
   */
  async overtaken(key: string, run: RunEntity, by?: string): Promise<void> {
    await this.documents.putDocument(run, STOP_CLEANUP, run.currentStep);
    const fresh = (await this.runs.findRun(key)) ?? run;
    if (fresh.status === 'running') {
      await closeStopped(this.visits, this.clock, fresh, by);
      return;
    }
    await this.runs.release(fresh, { status: 'stopped', reason: stoppedReason(by), stepStartedAt: null });
  }

  /** A Stop reached the run: every interrupt waiting on it ends as stopped, and its hold, if taken, is marked stopped. */
  wake(key: string): void {
    this.holds.stop(key);
    const woken = [...(this.waiters.get(key) ?? [])];
    for (const waiter of woken) waiter.abort.abort(WOKEN);
    // The dashboard hears at once that a waiting command no longer waits, before its interrupt unwinds.
    if (woken.some((waiter) => waiter.stepWait)) this.runs.notify(key, ['stateReason']);
  }

  /** The server closes: every waiting interrupt ends with ServerClosing, and every later one is refused at once. */
  close(): void {
    this.closed = true;
    for (const waiters of this.waiters.values()) {
      for (const waiter of waiters) waiter.abort.abort(new ServerClosing());
    }
  }

  /** True while an interrupt of the run is waiting or holds it. */
  interrupted(key: string): boolean {
    return this.holds.held(key) || (this.waiters.get(key)?.size ?? 0) > 0;
  }

  /** True while the key is held, or an interrupt waits on its step; an interrupt queued behind a hold does not count. */
  blocked(key: string): boolean {
    return this.holds.held(key) || [...(this.waiters.get(key) ?? [])].some((waiter) => waiter.stepWait !== null);
  }

  /**
   * The command and the step an interrupt waits on, with the next Docker try while Docker does not answer; null when none does.
   * A waiter a Stop has woken no longer waits, even while its Docker call is still at work.
   */
  leaving(key: string): { command: InterruptCommand; step: string; retryAt?: string } | null {
    for (const waiter of this.waiters.get(key) ?? []) {
      const wait = waiter.stepWait;
      if (wait && !waiter.abort.signal.aborted)
        return { command: waiter.command, step: wait.step, ...(wait.retryAt ? { retryAt: wait.retryAt } : {}) };
    }
    return null;
  }

  private register(key: string, waiter: Waiter): void {
    const set = this.waiters.get(key) ?? new Set<Waiter>();
    set.add(waiter);
    this.waiters.set(key, set);
  }

  private unregister(key: string, waiter: Waiter): void {
    const set = this.waiters.get(key);
    set?.delete(waiter);
    if (set?.size === 0) this.waiters.delete(key);
  }
}
