import { Injectable, Optional } from '@nestjs/common';
import { AppConfig } from '../../../config/env/env';
import { effortFields } from '../../../contract/steps/effort';
import type { EffortFields } from '../../../contract/steps/effort';
import { agentsFor, firstAvailable } from '../../../config/agents/agents';
import type { Agent } from '../../../config/agents/agents';
import type { LaunchResult } from '../visits/result-exchange';
import { ERROR_CODES } from '../../../contract/reasons/error-codes';
import { Clock } from '../../../core/clock';
import { RuntimeLimit } from '../../../core/errors/swarmloop-error';
import { recordStepEvent } from '../../../core/output/step-event-scope';
import type { VisitDraft } from '../../../history/visits/visit';
import type { RunEntity } from '../../../history/entities';
import type { LaunchOwner } from '../agent-start/agent-launch-request';
import { runtimeFor } from '../../../integrations/agent-runtime/agent-runtime.registry';
import { RuntimeCooldownRepository } from '../../../history/waits/runtime-cooldown.repository';
import type { CooldownKey } from '../../../history/waits/runtime-cooldown.repository';
import { RunRepository } from '../../../history/runs/run.repository';
import { startersOf } from '../../../history/runs/run-starter';
import { PersonalCredentials } from '../../../auth/tokens/personal-credentials.service';
import { VisitRepository } from '../../../history/visits/visit.repository';
import type { RuntimeName } from '../../../integrations/agent-runtime/runtime-name';
import type { Route } from '../../contract/step-contract';

/** What a launch that may move to another agent tells the failover. */
interface FailoverTarget extends EffortFields {
  run: LaunchOwner;
  login?: string | null;
  step: string;
  liveStep?: string;
  mode: string;
  runtime: RuntimeName;
  model: string;
  prompt: string;
  /** The full prompt for a new chat on another agent. A follow-up prompt only a resumed chat can use never goes there. */
  brief?: string;
  /** The full prompt for a new chat on the given runtime. A prompt built for another runtime may miss rule files it loads by itself. */
  briefFor?: (runtime: RuntimeName) => string;
  /** The role's skill and project rules for a runtime. The request keeps it, so the agent it moves to gets that runtime's text. */
  instructionsFor?: (runtime: RuntimeName) => string;
  freshPrompt?: string;
  resume?: boolean;
  auto?: boolean;
}

/** The furthest reset a provider's text may name. Provider windows are hours to a week. */
const MAX_RESET_MS = 7 * 24 * 3_600_000;

function clock(iso: string): string {
  return `${iso.slice(11, 16)} UTC`;
}

/** `<Runtime> hit its usage limit (resets 21:50 UTC).` The time is left out when the provider gave none. */
function limitText(runtime: RuntimeName, resetsAt: string | undefined): string {
  return `${runtimeFor(runtime).displayName} hit its usage limit${resetsAt ? ` (resets ${clock(resetsAt)})` : ''}.`;
}

/** A run that waits, with the runtimes whose cooldown it waits on. */
interface WaitingOnRuntimes {
  run: Pick<LaunchOwner, 'startedBy' | 'parentRunId'> & { key: string };
  runtimes: readonly RuntimeName[];
  /** The login the run's credentials are the person's: given, the run's starter is not looked up. */
  person?: string | null;
}

/**
 * The cooldown keys of each waiting run's runtimes, for the credentials of the run's starter, by the run's key.
 * The starters are read once for all the runs and the stored credentials once for all the starters, so the reads do not grow with the runs.
 */
export async function cooldownKeysOf(
  waiting: readonly WaitingOnRuntimes[],
  runs: RunRepository,
  credentials: PersonalCredentials,
): Promise<Map<string, CooldownKey[]>> {
  const unknown = waiting.filter((entry) => entry.person === undefined);
  const found = new Map(
    (
      await startersOf(
        runs,
        unknown.map(({ run }) => ({ startedBy: run.startedBy ?? null, parentRunId: run.parentRunId ?? null })),
      )
    ).map((login, index) => [unknown[index].run.key, login]),
  );
  const starters = waiting.map((entry) =>
    entry.person === undefined ? (found.get(entry.run.key) ?? null) : entry.person,
  );
  const logins = [...new Set(starters.filter((login): login is string => login !== null))];
  const runtimes = [...new Set(waiting.flatMap((entry) => entry.runtimes))];
  const keyOf = await credentials.credentialKeysOf(runtimes, logins);
  return new Map(
    waiting.map((entry, index) => [
      entry.run.key,
      entry.runtimes.map((runtime) => ({ runtime, credential: keyOf(runtime, starters[index] ?? null) })),
    ]),
  );
}

/** The cooldown keys of `runtimes` for the credentials of the run's starter. Without a store they are the server's own, `env`. */
export async function cooldownKeys(
  run: Pick<LaunchOwner, 'startedBy' | 'parentRunId'>,
  runtimes: readonly RuntimeName[],
  runs?: RunRepository,
  credentials?: PersonalCredentials,
  login?: string | null,
): Promise<CooldownKey[]> {
  if (!credentials) {
    return runtimes.map((runtime) => ({ runtime, credential: 'env' }));
  }
  if (login !== undefined || !runs) {
    const keyOf = await credentials.credentialKeysOf(runtimes, login ? [login] : []);
    return runtimes.map((runtime) => ({ runtime, credential: keyOf(runtime, login ?? null) }));
  }
  const alone = { key: '', startedBy: run.startedBy ?? null, parentRunId: run.parentRunId ?? null };
  return (await cooldownKeysOf([{ run: alone, runtimes }], runs, credentials)).get('') ?? [];
}

/**
 * What a provider limit does to a launch: the runtime cools down, the limited launch is recorded and not counted as an
 * attempt, and the launch goes on at once with the next agent of the role, or the run waits when none is left.
 */
@Injectable()
export class LimitFailover {
  constructor(
    private readonly config: AppConfig,
    private readonly clock: Clock,
    private readonly cooldowns: RuntimeCooldownRepository,
    private readonly visits: VisitRepository,
    @Optional() private readonly runs?: RunRepository,
    @Optional() private readonly credentials?: PersonalCredentials,
  ) {}

  /** A new launch skips a cooling runtime. A person's Resume goes ahead on the agent it has even then. */
  async start<T extends FailoverTarget>(request: T): Promise<T> {
    const cooling = await this.cooldowns.cooling(this.clock.now(), await this.keys(request));
    if (!cooling.has(request.runtime)) {
      return request;
    }
    const next = this.available(request, cooling);
    if (next) {
      const moved = this.moveTo(request, next);
      return next.runtime !== request.runtime && request.briefFor
        ? { ...moved, prompt: request.briefFor(next.runtime) }
        : moved;
    }
    if (request.auto) {
      throw await this.waiting(request, request.runtime, undefined);
    }
    return request;
  }

  /** Records a limited launch. Returns the request moved to the next agent, or throws `RuntimeLimit` when none is left. */
  async limited<T extends FailoverTarget>(request: T, result: LaunchResult): Promise<T> {
    const { window } = result.limit ?? {};
    const now = this.clock.now();
    // A reset far in the future is not a provider's window: the default cooldown applies, and no time is shown.
    const named = Date.parse(result.limit?.resetsAt ?? '');
    const known = named > now && named <= now + MAX_RESET_MS;
    const resetsAt = known ? new Date(named).toISOString() : undefined;
    const end = known ? named : now + this.config.env.LIMIT_COOLDOWN_MIN * 60_000;
    const keys = await this.keys(request);
    await this.cooldowns.set(keys[0], end, known);
    await this.recordLimit(request, this.visit(request, result));
    const next = this.available(request, await this.cooldowns.cooling(now, keys));
    if (!next) {
      throw await this.waiting(request, request.runtime, window, resetsAt);
    }
    const continuedWith = `${next.runtime}:${next.model}`;
    recordStepEvent({
      kind: 'agent.limited',
      runtime: request.runtime,
      window,
      resetsAt,
      continuedWith,
      text: `${limitText(request.runtime, resetsAt)} Continued with ${continuedWith}.`,
    });
    // A chat cannot move between runtimes: the new agent starts a new chat with the full brief.
    return {
      ...this.moveTo(request, next),
      resume: false,
      prompt: request.briefFor?.(next.runtime) ?? request.brief ?? request.prompt,
      freshPrompt: undefined,
    };
  }

  /** The first agent of the owner's list whose runtime is not cooling down. A run's list is the one of its role and tier. */
  private available(request: FailoverTarget, cooling: ReadonlySet<string>): Agent | null {
    return firstAvailable(this.agentList(request), cooling);
  }

  private agentList(request: FailoverTarget): Agent[] {
    return request.run.roleAgents ?? agentsFor(this.config.env, request.run, this.use(request));
  }

  /** An owner that records its own limited visits does; any other owner is a run, whose visit goes to its rows. */
  private recordLimit(request: FailoverTarget, visit: VisitDraft): Promise<unknown> {
    return request.run.recordLimit?.(visit) ?? this.visits.finishVisit(request.run as RunEntity, visit);
  }

  /**
   * The request on the next agent, which brings its own effort: the old agent's level never stays on it. The readers
   * stay the request's own: the list the next agent comes from is the step's, not always the use of this launch.
   */
  private moveTo<T extends FailoverTarget>(request: T, next: Agent): T {
    const { effort: _effort, effortNote: _effortNote, ...rest } = request;
    const { helpers: _helpers, ...agent } = next;
    return { ...rest, ...agent } as T;
  }

  /** The error of a step whose every agent of the role is limited. It says when the run goes on. */
  private async waiting(
    request: FailoverTarget,
    runtime: RuntimeName,
    window: string | undefined,
    resetsAt?: string,
  ): Promise<RuntimeLimit> {
    const { until, resumeAt } = await this.cooldowns.earliest(await this.keys(request));
    const resumesAt = new Date(resumeAt).toISOString();
    const reset = resetsAt ?? (until > 0 ? new Date(until).toISOString() : undefined);
    const text = `${limitText(runtime, reset)} Every agent of the role is limited. The run goes on at ${clock(resumesAt)}.`;
    recordStepEvent({ kind: 'agent.limited', runtime, window, resetsAt: reset, resumesAt, text });
    return new RuntimeLimit(text, runtime, resumesAt, window, reset);
  }

  /** The keys of the request's runtime and the runtimes of its role, for the run's credentials. */
  private keys(request: FailoverTarget): Promise<CooldownKey[]> {
    const role = this.agentList(request).map((agent) => agent.runtime);
    return cooldownKeys(
      request.run,
      [...new Set([request.runtime, ...role])],
      this.runs,
      this.credentials,
      request.login,
    );
  }

  private use(request: FailoverTarget): string {
    return request.liveStep ?? request.step;
  }

  private visit(request: FailoverTarget, result: LaunchResult): VisitDraft {
    return {
      step: this.use(request),
      runtime: request.runtime,
      model: request.model,
      ...effortFields(request),
      mode: request.mode,
      startedAt: result.startedAt,
      finishedAt: result.finishedAt,
      durationMs: result.durationMs,
      status: 'interrupted',
      exitCode: result.exitCode,
      killReason: ERROR_CODES.RUNTIME_LIMIT,
      tokensIn: result.tokensIn,
      tokensOut: result.tokensOut,
      usd: result.usd,
      samples: result.samples,
      callIds: result.callIds,
      document: null,
      documents: [],
      resumed: result.resumed,
    };
  }
}

/** The route of a step that waits for a provider limit to end. */
export function limitRoute(error: RuntimeLimit): Route {
  return {
    to: 'wait',
    reason: error.message,
    code: ERROR_CODES.RUNTIME_LIMIT,
    limit: { runtime: error.runtime, window: error.window, resetsAt: error.resetsAt, resumesAt: error.resumesAt },
  };
}
