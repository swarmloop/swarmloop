import type { SwarmloopEnv } from '../../../config/env/env';
import type { RunStop } from '../../../agent/run/stop';
import { assertNotStopped } from '../../../agent/run/step-stopped';
import { delay } from '../../../core/runtime/delay';
import type { CodeHost } from '../../../integrations/code-host/code-host';
import type { StepContext } from '../../step-core';
import type { StepResult } from '../../contract/step-contract';
import { rerunJobs, type StartedAttempt } from '../../shared/ci-outage/rerun-jobs';
import { RERUN_PAUSES_MS } from '../../shared/ci-outage/rerun-pauses';
import { finishedRuns } from './host';
import { infraBlockedEnd } from './infra-end';
import type { CiScope } from './no-ci';
import { unstartedRuns, type InfraCode, type Seen, type Verdict } from '../report/report';

/** What the infra route needs from the pipeline step: the stop signal, a new wait and the routing of what it saw. */
interface InfraDeps {
  runStop: RunStop;
  watch: (
    ctx: StepContext,
    records: CiScope['records'],
    env: SwarmloopEnv,
    host: CodeHost,
    started: StartedAttempt[],
  ) => Promise<WatchedCi>;
  route: (
    ctx: StepContext,
    env: SwarmloopEnv,
    scope: CiScope,
    seen: Seen[],
    verdict: Verdict,
    host: CodeHost,
    reruns: number,
    rerun: boolean,
  ) => Promise<StepResult>;
}

interface WatchedCi {
  seen: Seen[];
  verdict: Verdict;
}

/** What one infra route works on: the run, the CI it looked at, why it is infra and how many reruns it had. */
interface InfraCase {
  ctx: StepContext;
  env: SwarmloopEnv;
  scope: CiScope;
  seen: Seen[];
  code: InfraCode;
  host: CodeHost;
  reruns: number;
  rerun: boolean;
}

/**
 * A finished run with no failed job: the cause is on the CI side, so nothing goes to an agent.
 * Its jobs are re-run after each pause of RERUN_PAUSES_MS, then the run is routed again; when the last one ends the same way the run blocks.
 */
export async function infraRoute(deps: InfraDeps, infra: InfraCase): Promise<StepResult> {
  const { ctx, env, scope, seen, code, host, reruns, rerun } = infra;
  const { opened } = ctx;
  const finished = finishedRuns(seen);
  const unstarted = unstartedRuns(seen);
  const pause = unstarted.length > 0 ? undefined : RERUN_PAUSES_MS[reruns];
  const errors: string[] = [];
  if (pause !== undefined) {
    await delay(pause, deps.runStop.signal(opened.run.key));
    assertNotStopped(deps.runStop, opened.run.key);
    const { refused, started } = await rerunJobs(host, finished);
    errors.push(...refused);
    if (errors.length === 0) {
      const watched = await deps.watch(ctx, scope.records, env, host, started);
      return deps.route(ctx, env, scope, watched.seen, watched.verdict, host, reruns + 1, rerun);
    }
  }
  return infraBlockedEnd({
    opened,
    host,
    code,
    seen,
    unstarted,
    finished,
    reruns,
    errors,
    startTimeoutMs: env.PIPELINE_START_TIMEOUT_MS,
  });
}
