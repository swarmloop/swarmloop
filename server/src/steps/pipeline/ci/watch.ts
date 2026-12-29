import type { SwarmloopEnv } from '../../../config/env/env';
import type { CodeHost, PipelineRef } from '../../../integrations/code-host/code-host';
import type { AwakeTime } from '../../../core/runtime/awake-time';
import type { RunStop } from '../../../agent/run/stop';
import { delay } from '../../../core/runtime/delay';
import { untilHalted } from '../../../core/errors/halted-runs';
import { assertNotStopped } from '../../../agent/run/step-stopped';
import type { StepContext } from '../../step-core';
import type { StoredOrigins } from '../report/report';
import type { StartedAttempt } from '../../shared/ci-outage/rerun-jobs';
import { diagnoseMissing, missingRuns } from './missing-pipeline';
import { externalWork, verdictOf, waitingFor, type Seen, type Verdict } from '../report/report';
import { loadSeen } from '../delivery/load-seen';
import { stuckAtStart } from './stuck-start';

/** What the wait for CI needs from its step: the awake clock of this wait, the run's stop and the stored origins. */
interface WatchDeps {
  awake: AwakeTime;
  runStop: RunStop;
  origins: StoredOrigins;
}

/** True when the host still shows a run at an attempt older than the one a re-run request started: the old state, not the re-run's result. */
function showsOldAttempt(seen: Seen[], started: StartedAttempt[]): boolean {
  return started.some((request) =>
    seen.some(
      (item) =>
        item.project === request.project &&
        item.runs.some((run) => run.id === request.id && run.attempt !== undefined && run.attempt < request.attempt),
    ),
  );
}

/** True while the verdict still asks for a look: a run held at an old attempt, a wait, no run yet, or a green that may lack a run. */
function keepsWatching(verdict: Verdict, held: boolean): boolean {
  return held || verdict === 'wait' || verdict === 'absent' || verdict === 'green';
}

/** Tells the activity log what the run waits for, once per change. Returns the text said last. */
async function sayWaiting(
  ctx: StepContext,
  seen: Seen[],
  verdict: Verdict,
  said: string | null,
): Promise<string | null> {
  const waiting = verdict === 'wait' ? waitingFor(seen) : null;
  if (waiting && waiting !== said) {
    await ctx.activity(waiting, () => Promise.resolve());
  }
  return waiting ?? said;
}

/** The attempts a re-run request started, named as CI that may still run before the host shows them. */
function startedWork(started: StartedAttempt[]): string[] {
  return started.map((item) => `${item.project} pipeline ${item.id}`);
}

/**
 * Ends a wait of the watch on its run's halt: the step leaves stopped, naming the CI that may still run (`external`). A
 * wait that fails for another reason passes its error on.
 */
function untilStopped<T>(runStop: RunStop, key: string, external: string[], wait: Promise<T>): Promise<T> {
  return untilHalted(wait, runStop.signal(key)).catch((error: unknown) => {
    assertNotStopped(runStop, key, external);
    throw error;
  });
}

/**
 * True when a look at refs that wait for no run ends the wait: a green with no repository missing its run, no run anywhere
 * with no repository missing, or a host that names a cause (a conflict or a closed request) for a repository with no run.
 * A diagnosis with no code waits for the next look; settle routes a cause.
 */
async function lookEndsWait(
  ctx: StepContext,
  records: PipelineRef[],
  host: CodeHost,
  { awake, origins }: Pick<WatchDeps, 'awake' | 'origins'>,
  seen: Seen[],
  verdict: Verdict,
): Promise<boolean> {
  const missing = await awake.run(() => missingRuns(ctx, origins, seen));
  const someMissing = Boolean(missing && missing.length > 0);
  if (verdict === 'green' && !someMissing) {
    return true;
  }
  if (verdict === 'absent' && missing?.length === 0) {
    return true;
  }
  if (!someMissing) {
    return false;
  }
  const causes = await awake.run(() => diagnoseMissing(host, records, seen));
  return causes.some(({ diagnosis }) => Boolean(diagnosis.code));
}

/**
 * The first look at the CI of every ref (the given one, or a new load), then the wait for a run that has not started or has
 * not ended. A look that finds no run asks the host why. After a re-run request, `started` names the attempts it started: a run the host still shows at an older attempt is waited for.
 */
export async function watchCi(
  ctx: StepContext,
  records: PipelineRef[],
  env: SwarmloopEnv,
  host: CodeHost,
  { awake, runStop, origins }: WatchDeps,
  firstLook?: Seen[],
  started: StartedAttempt[] = [],
): Promise<{ seen: Seen[]; verdict: Verdict }> {
  const key = ctx.opened.run.key;
  assertNotStopped(runStop, key);
  let seen =
    firstLook ??
    (await untilStopped(
      runStop,
      key,
      startedWork(started),
      awake.run(() => loadSeen(records, host, false)),
    ));
  let verdict = verdictOf(seen);
  let held = showsOldAttempt(seen, started);
  let said: string | null = null;
  const unstartedSince = new Map<number, number>();
  stuckAtStart(unstartedSince, seen, awake.elapsedMs(), env.PIPELINE_START_TIMEOUT_MS);
  while (awake.elapsedMs() < env.PIPELINE_TIMEOUT_MS && keepsWatching(verdict, held)) {
    const waiting = held || verdict === 'wait';
    if (
      !waiting &&
      (await untilStopped(
        runStop,
        key,
        externalWork(seen),
        lookEndsWait(ctx, records, host, { awake, origins }, seen, verdict),
      ))
    ) {
      break;
    }
    const limit = waiting ? env.PIPELINE_TIMEOUT_MS : env.PIPELINE_START_TIMEOUT_MS;
    const pause = Math.min(env.TICK_MS, limit - awake.elapsedMs());
    if (pause <= 0) {
      break;
    }
    await untilStopped(runStop, key, externalWork(seen), delay(pause, runStop.signal(key)));
    assertNotStopped(runStop, key, externalWork(seen));
    seen = await untilStopped(
      runStop,
      key,
      externalWork(seen),
      awake.run(() => loadSeen(records, host)),
    );
    verdict = verdictOf(seen);
    held = showsOldAttempt(seen, started);
    said = await sayWaiting(ctx, seen, verdict, said);
    if (stuckAtStart(unstartedSince, seen, awake.elapsedMs(), env.PIPELINE_START_TIMEOUT_MS)) {
      return { seen, verdict: 'unstarted' };
    }
  }
  return { seen, verdict };
}
