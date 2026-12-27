import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { RequirementsVia } from '../../integrations/requirements-source/requirements-source.registry';
import { databasePassword } from './database-password';

/** The base urls and server tokens of the code hosts. `env.schema.ts` declares the keys, next to their list. */
// eslint-disable-next-line @typescript-eslint/no-empty-object-type -- declaration merging: the keys are added in env.schema.ts
export interface CodeHostServerEnv {}

/** The client ids and secrets of the code hosts' login apps. `env.schema.ts` declares the keys, next to their list. */
// eslint-disable-next-line @typescript-eslint/no-empty-object-type -- declaration merging: the keys are added in env.schema.ts
export interface CodeHostLoginEnv {}

/** The credentials of the agent runtimes. `env.schema.ts` declares the keys, next to their list. */
// eslint-disable-next-line @typescript-eslint/no-empty-object-type -- declaration merging: the keys are added in env.schema.ts
export interface RuntimeEnv {}

/** The connection settings of the issue trackers. `env.schema.ts` declares the keys, next to their list. */
// eslint-disable-next-line @typescript-eslint/no-empty-object-type -- declaration merging: the keys are added in env.schema.ts
export interface IssueTrackerEnv {}

export interface SwarmloopEnv extends CodeHostServerEnv, CodeHostLoginEnv, RuntimeEnv, IssueTrackerEnv {
  REQUIREMENTS_VIA: RequirementsVia;
  ISSUE_TRACKER: string;
  MAX_RETURNS: number;
  MAX_PIPELINE_RETURNS: number;
  MAX_LAUNCHES: number;
  CHECKS_PARALLEL: number | null;
  AGENTS_PARALLEL: number | null;
  RESERVE_MEMORY_GB: number;
  LIMIT_COOLDOWN_MIN: number;
  STOP_GRACE_S: number;
  RECONCILE_MS: number;
  MERGE_WATCH_MIN: number;
  /** The retired RETAIN_DONE_DAYS as the environment gives it, read only by the one-time import of the retention setting. */
  LEGACY_RETAIN_DONE_DAYS: number | null;
  MIN_FREE_GB: number;
  DOCKER_PRUNE: boolean;
  MAX_RUN_USD: number;
  STEP_USD_MAX: number | null;
  STEP_TOKEN_MAX: number | null;
  IDLE_TIMEOUT_MS: number;
  LOOP_REPEAT: number;
  SANDBOX_EGRESS: 'proxy' | 'open';
  SANDBOX_DOCKER_RUNTIME: string;
  TICK_MS: number;
  REQUIREMENTS_TIMEOUT_MS: number;
  RESEARCH_TIMEOUT_MS: number;
  PLAN_TIMEOUT_MS: number;
  BACKLOG_PLAN_TIMEOUT_MS: number;
  IMPLEMENT_TIMEOUT_MS: number;
  CODE_REVIEW_TIMEOUT_MS: number;
  MERGE_REQUEST_TIMEOUT_MS: number;
  PIPELINE_TIMEOUT_MS: number;
  PIPELINE_START_TIMEOUT_MS: number;
  AGENTS_PLAN: string;
  AGENTS_IMPLEMENT: string;
  AGENTS_REVIEW: string;
  AGENTS_SUBTASK_PLAN: string;
  AGENTS_SUBTASK_IMPLEMENT: string;
  AGENTS_SUBTASK_REVIEW: string;
  AGENTS_BACKLOG_PLAN: string;
  AGENTS_READ: string;
  READ_ROLES: string;
  BACKLOG_CHAT_CONTEXT_SHARE: number;
  EPIC_EFFORT: string;
  EPIC_REPLAN_EVERY_MERGE: boolean;
  SPLIT: 'auto' | 'off';
  SPLIT_MAX_TASKS: number;
  RUNS_PARALLEL: number | null;
  SWARMLOOP_ROOT: string | undefined;
  CHECKOUTS_ROOT: string | undefined;
  SWARMLOOP_API_PORT: number;
  SWARMLOOP_API_HOST: string;
  SWARMLOOP_BUILD_VERSION: string;
  SWARMLOOP_BUILD_REVISION: string;
  SWARMLOOP_SOURCE_URL: string;
  SWARMLOOP_PUBLIC_URL: string;
  RENDERER_CDP_URL: string;
  SWARMLOOP_REPOS: string[];
  SWARMLOOP_ALLOW: string;
  SWARMLOOP_TOKEN: string;
  SWARMLOOP_SECRET: string;
  DATABASE_HOST: string;
  DATABASE_PORT: number;
  DATABASE_NAME: string;
  DATABASE_USER: string;
  DATABASE_PASSWORD: string;
  DATABASE_PASSWORD_FILE: string;
  DATABASE_POOL: number;
}

/** An empty limit means there is no cap. Zero is a real cap. */
export function optionalLimit(value: unknown): number | null {
  if (value === undefined || value === null || value === '') {
    return null;
  }
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function splitList(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((name) => name.trim())
    .filter((name) => name.length > 0);
}

/** The validated env, read once at startup and injected wherever services need config. */
export class AppConfig {
  constructor(readonly env: SwarmloopEnv) {}
}

/** The short form that named agents before the lists. It is ignored, with one warning. */
function warnIgnoredAgentEnv(config: ConfigService): void {
  const set = ['RUNTIME', 'MODEL_PLAN', 'MODEL_IMPLEMENT'].filter((name) => config.get(name) !== undefined);
  if (set.length === 0) {
    return;
  }
  const names = set.length > 1 ? `${set.slice(0, -1).join(', ')} and ${set[set.length - 1]}` : set[0];
  new Logger('Config').warn(
    `${names} ${set.length > 1 ? 'are' : 'is'} no longer read: the agents are AGENTS_PLAN, AGENTS_IMPLEMENT and AGENTS_REVIEW`,
  );
}

/** The run's count of agent calls and its token cap are gone: a run has one budget, MAX_RUN_USD. */
function warnRetiredBudgets(config: ConfigService): void {
  const set = ['MAX_AGENT_CALLS', 'MAX_RUN_TOKENS'].filter((name) => config.get(name) !== undefined);
  if (set.length === 0) {
    return;
  }
  new Logger('Config').warn(
    `${set.join(' and ')} ${set.length > 1 ? 'are' : 'is'} no longer read: a run has one budget, MAX_RUN_USD`,
  );
}

/** The backlog's own reader list is gone: one list, `AGENTS_READ`, serves every role `READ_ROLES` names. */
function warnRetiredReadList(config: ConfigService): void {
  if (config.get('AGENTS_BACKLOG_READ') !== undefined) {
    new Logger('Config').warn(
      'AGENTS_BACKLOG_READ is no longer read: the reader list is AGENTS_READ and READ_ROLES names the roles that get it',
    );
  }
}

/** The two limits on runs became one: `RUNS_PARALLEL` bounds every run on the server. */
function warnRetiredRunLimits(config: ConfigService): void {
  const set = ['SUBTASKS_PARALLEL', 'BACKLOG_PARALLEL'].filter((name) => config.get(name) !== undefined);
  if (set.length === 0) {
    return;
  }
  new Logger('Config').warn(
    `${set.join(' and ')} ${set.length > 1 ? 'are' : 'is'} no longer read: RUNS_PARALLEL bounds every run on the server`,
  );
}

/** After a restart the server ends the containers a stopped server left at once, so there is no wait to set. */
function warnRetiredRecoverWait(config: ConfigService): void {
  if (config.get('RECOVER_WAIT_MS') === undefined) {
    return;
  }
  new Logger('Config').warn(
    'RECOVER_WAIT_MS is no longer read: after a restart the server ends the containers it left at once and starts the step again',
  );
}

function readStrings<Key extends string>(config: ConfigService, keys: readonly Key[]): Record<Key, string> {
  return Object.fromEntries(keys.map((key) => [key, config.getOrThrow<string>(key)])) as Record<Key, string>;
}

/** The env keys the code hosts own: their base urls and tokens, then their login apps. */
export interface HostEnvKeys {
  readonly server: readonly string[];
  readonly login: readonly string[];
}

/** The env keys the agent runtimes and the issue trackers own, given by their adapters. */
export interface AdapterEnvKeys {
  readonly runtime: readonly (keyof RuntimeEnv)[];
  readonly tracker: readonly (keyof IssueTrackerEnv)[];
}

export function readEnv(config: ConfigService, hostKeys: HostEnvKeys, adapterKeys: AdapterEnvKeys): SwarmloopEnv {
  if (config.get('MODEL_RESEARCH') !== undefined) {
    new Logger('Config').warn('MODEL_RESEARCH is set but was never read: research runs on AGENTS_PLAN');
  }
  warnIgnoredAgentEnv(config);
  warnRetiredBudgets(config);
  warnRetiredReadList(config);
  warnRetiredRunLimits(config);
  warnRetiredRecoverWait(config);
  const root = config.get<string>('SWARMLOOP_ROOT');
  const checkoutsRoot = config.get<string>('CHECKOUTS_ROOT');
  const env = {
    REQUIREMENTS_VIA: config.getOrThrow<RequirementsVia>('REQUIREMENTS_VIA'),
    ISSUE_TRACKER: config.getOrThrow<string>('ISSUE_TRACKER'),
    ...readStrings(config, adapterKeys.tracker),
    ...readStrings(config, hostKeys.server),
    ...readStrings(config, adapterKeys.runtime),
    MAX_RETURNS: config.getOrThrow<number>('MAX_RETURNS'),
    MAX_PIPELINE_RETURNS: config.getOrThrow<number>('MAX_PIPELINE_RETURNS'),
    MAX_LAUNCHES: config.getOrThrow<number>('MAX_LAUNCHES'),
    CHECKS_PARALLEL: optionalLimit(config.get('CHECKS_PARALLEL')),
    AGENTS_PARALLEL: optionalLimit(config.get('AGENTS_PARALLEL')),
    RESERVE_MEMORY_GB: config.getOrThrow<number>('RESERVE_MEMORY_GB'),
    LIMIT_COOLDOWN_MIN: config.getOrThrow<number>('LIMIT_COOLDOWN_MIN'),
    STOP_GRACE_S: config.getOrThrow<number>('STOP_GRACE_S'),
    RECONCILE_MS: config.getOrThrow<number>('RECONCILE_MS'),
    MERGE_WATCH_MIN: config.getOrThrow<number>('MERGE_WATCH_MIN'),
    LEGACY_RETAIN_DONE_DAYS: optionalLimit(config.get('RETAIN_DONE_DAYS')),
    MIN_FREE_GB: config.getOrThrow<number>('MIN_FREE_GB'),
    DOCKER_PRUNE: config.getOrThrow<boolean>('DOCKER_PRUNE'),
    MAX_RUN_USD: config.getOrThrow<number>('MAX_RUN_USD'),
    STEP_USD_MAX: optionalLimit(config.get('STEP_USD_MAX')),
    STEP_TOKEN_MAX: optionalLimit(config.get('STEP_TOKEN_MAX')),
    IDLE_TIMEOUT_MS: config.getOrThrow<number>('IDLE_TIMEOUT_MS'),
    LOOP_REPEAT: config.getOrThrow<number>('LOOP_REPEAT'),
    SANDBOX_EGRESS: config.getOrThrow<'proxy' | 'open'>('SANDBOX_EGRESS'),
    SANDBOX_DOCKER_RUNTIME: config.getOrThrow<string>('SANDBOX_DOCKER_RUNTIME'),
    TICK_MS: config.getOrThrow<number>('TICK_MS'),
    REQUIREMENTS_TIMEOUT_MS: config.getOrThrow<number>('REQUIREMENTS_TIMEOUT_MS'),
    RESEARCH_TIMEOUT_MS: config.getOrThrow<number>('RESEARCH_TIMEOUT_MS'),
    PLAN_TIMEOUT_MS: config.getOrThrow<number>('PLAN_TIMEOUT_MS'),
    BACKLOG_PLAN_TIMEOUT_MS: config.getOrThrow<number>('BACKLOG_PLAN_TIMEOUT_MS'),
    IMPLEMENT_TIMEOUT_MS: config.getOrThrow<number>('IMPLEMENT_TIMEOUT_MS'),
    CODE_REVIEW_TIMEOUT_MS: config.getOrThrow<number>('CODE_REVIEW_TIMEOUT_MS'),
    MERGE_REQUEST_TIMEOUT_MS: config.getOrThrow<number>('MERGE_REQUEST_TIMEOUT_MS'),
    PIPELINE_TIMEOUT_MS: config.getOrThrow<number>('PIPELINE_TIMEOUT_MS'),
    PIPELINE_START_TIMEOUT_MS: config.getOrThrow<number>('PIPELINE_START_TIMEOUT_MS'),
    AGENTS_PLAN: config.getOrThrow<string>('AGENTS_PLAN'),
    AGENTS_IMPLEMENT: config.getOrThrow<string>('AGENTS_IMPLEMENT'),
    AGENTS_REVIEW: config.getOrThrow<string>('AGENTS_REVIEW'),
    AGENTS_SUBTASK_PLAN: config.getOrThrow<string>('AGENTS_SUBTASK_PLAN'),
    AGENTS_SUBTASK_IMPLEMENT: config.getOrThrow<string>('AGENTS_SUBTASK_IMPLEMENT'),
    AGENTS_SUBTASK_REVIEW: config.getOrThrow<string>('AGENTS_SUBTASK_REVIEW'),
    AGENTS_BACKLOG_PLAN: config.getOrThrow<string>('AGENTS_BACKLOG_PLAN'),
    AGENTS_READ: config.getOrThrow<string>('AGENTS_READ'),
    READ_ROLES: config.getOrThrow<string>('READ_ROLES'),
    BACKLOG_CHAT_CONTEXT_SHARE: config.getOrThrow<number>('BACKLOG_CHAT_CONTEXT_SHARE'),
    EPIC_EFFORT: config.getOrThrow<string>('EPIC_EFFORT'),
    EPIC_REPLAN_EVERY_MERGE: config.getOrThrow<boolean>('EPIC_REPLAN_EVERY_MERGE'),
    SPLIT: config.getOrThrow<'auto' | 'off'>('SPLIT'),
    SPLIT_MAX_TASKS: config.getOrThrow<number>('SPLIT_MAX_TASKS'),
    RUNS_PARALLEL: optionalLimit(config.get('RUNS_PARALLEL')),
    SWARMLOOP_ROOT: root ? root : undefined,
    CHECKOUTS_ROOT: checkoutsRoot ? checkoutsRoot : undefined,
    SWARMLOOP_API_PORT: config.getOrThrow<number>('SWARMLOOP_API_PORT'),
    SWARMLOOP_API_HOST: config.getOrThrow<string>('SWARMLOOP_API_HOST'),
    SWARMLOOP_BUILD_VERSION: config.getOrThrow<string>('SWARMLOOP_BUILD_VERSION'),
    SWARMLOOP_BUILD_REVISION: config.getOrThrow<string>('SWARMLOOP_BUILD_REVISION'),
    SWARMLOOP_SOURCE_URL: config.getOrThrow<string>('SWARMLOOP_SOURCE_URL'),
    SWARMLOOP_PUBLIC_URL: config.getOrThrow<string>('SWARMLOOP_PUBLIC_URL'),
    RENDERER_CDP_URL: config.getOrThrow<string>('RENDERER_CDP_URL'),
    SWARMLOOP_REPOS: splitList(config.get<string>('SWARMLOOP_REPOS')),
    ...readStrings(config, hostKeys.login),
    SWARMLOOP_ALLOW: config.getOrThrow<string>('SWARMLOOP_ALLOW'),
    SWARMLOOP_TOKEN: config.getOrThrow<string>('SWARMLOOP_TOKEN'),
    SWARMLOOP_SECRET: config.getOrThrow<string>('SWARMLOOP_SECRET'),
    DATABASE_HOST: config.getOrThrow<string>('DATABASE_HOST'),
    DATABASE_PORT: config.getOrThrow<number>('DATABASE_PORT'),
    DATABASE_NAME: config.getOrThrow<string>('DATABASE_NAME'),
    DATABASE_USER: config.getOrThrow<string>('DATABASE_USER'),
    DATABASE_PASSWORD: databasePassword(
      config.getOrThrow<string>('DATABASE_PASSWORD'),
      config.getOrThrow<string>('DATABASE_PASSWORD_FILE'),
    ),
    DATABASE_PASSWORD_FILE: config.getOrThrow<string>('DATABASE_PASSWORD_FILE'),
    DATABASE_POOL: config.getOrThrow<number>('DATABASE_POOL'),
  };
  return env as SwarmloopEnv;
}
