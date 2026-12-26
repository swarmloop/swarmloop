import Joi from 'joi';
import { parseAllow } from '../../auth/guard/allow-list';
import { EFFORTS } from '../../contract/steps/effort';
import { issueTrackerAdapters } from '../../integrations/issue-tracker/issue-tracker.registry';
import { names } from '../../integrations/requirements-source/requirements-source.registry';

/** The env keys of the code hosts' base urls and server tokens. */
export const CODE_HOST_ENV_KEYS = ['GITLAB_BASE_URL', 'GITLAB_TOKEN', 'GITHUB_BASE_URL', 'GITHUB_TOKEN'] as const;

/** The env keys of the code hosts' login applications. */
export const CODE_HOST_LOGIN_ENV_KEYS = [
  'GITHUB_OAUTH_CLIENT_ID',
  'GITHUB_OAUTH_CLIENT_SECRET',
  'GITLAB_OAUTH_CLIENT_ID',
  'GITLAB_OAUTH_CLIENT_SECRET',
] as const;

/** The env keys of the agent runtimes' credentials. */
export const RUNTIME_ENV_KEYS = [
  'CURSOR_API_KEY',
  'ANTHROPIC_API_KEY',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'CODEX_AUTH',
  'CODEX_API_KEY',
] as const;

/** The env keys of the issue trackers' connection settings. */
export const ISSUE_TRACKER_ENV_KEYS = ['JIRA_BASE_URL', 'JIRA_EMAIL', 'JIRA_API_TOKEN', 'JIRA_PROJECTS'] as const;

declare module './env' {
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type -- declaration merging: this adds the keys to the interface env.ts declares
  interface CodeHostServerEnv extends Record<(typeof CODE_HOST_ENV_KEYS)[number], string> {}
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type -- declaration merging: this adds the keys to the interface env.ts declares
  interface CodeHostLoginEnv extends Record<(typeof CODE_HOST_LOGIN_ENV_KEYS)[number], string> {}
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type -- declaration merging: this adds the keys to the interface env.ts declares
  interface RuntimeEnv extends Record<(typeof RUNTIME_ENV_KEYS)[number], string> {}
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type -- declaration merging: this adds the keys to the interface env.ts declares
  interface IssueTrackerEnv extends Record<(typeof ISSUE_TRACKER_ENV_KEYS)[number], string> {}
}

/** The Joi entries of keys that hold a string and may be empty. */
function optionalStrings(keys: readonly string[]): Record<string, Joi.StringSchema> {
  return Object.fromEntries(keys.map((key) => [key, Joi.string().allow('')]));
}

const MAIN_AGENTS_MISSING = '{{#key}} is missing: set it as in defaults.env';

/** Missing lists come from defaults.env; explicitly empty lists are invalid. */
function mainAgents(): Joi.StringSchema {
  return Joi.string().messages({ 'string.empty': MAIN_AGENTS_MISSING });
}

export const envSchema = Joi.object({
  REQUIREMENTS_VIA: Joi.string().valid(...names),
  ISSUE_TRACKER: Joi.string().valid(...issueTrackerAdapters().map((adapter) => adapter.name)),
  ...optionalStrings(ISSUE_TRACKER_ENV_KEYS),
  GITLAB_BASE_URL: Joi.string().allow(''),
  GITLAB_TOKEN: Joi.string().allow(''),
  GITHUB_BASE_URL: Joi.string().allow(''),
  GITHUB_TOKEN: Joi.string().allow(''),
  ...optionalStrings(RUNTIME_ENV_KEYS),
  MAX_RETURNS: Joi.number().integer().min(1),
  MAX_PIPELINE_RETURNS: Joi.number().integer().min(1),
  MAX_LAUNCHES: Joi.number().integer().min(1),
  CHECKS_PARALLEL: Joi.number().integer().min(1),
  AGENTS_PARALLEL: Joi.number().integer().min(1),
  RESERVE_MEMORY_GB: Joi.number().min(0),
  LIMIT_COOLDOWN_MIN: Joi.number().integer().min(1),
  STOP_GRACE_S: Joi.number().integer().min(1),
  RECONCILE_MS: Joi.number().integer().min(1),
  MERGE_WATCH_MIN: Joi.number().integer().min(1),
  RECOVER_WAIT_MS: Joi.number().integer().min(1),
  MIN_FREE_GB: Joi.number().min(0),
  DOCKER_PRUNE: Joi.boolean(),
  MAX_RUN_USD: Joi.number(),
  STEP_USD_MAX: Joi.number().empty('').optional(),
  STEP_TOKEN_MAX: Joi.number().empty('').optional(),
  IDLE_TIMEOUT_MS: Joi.number(),
  LOOP_REPEAT: Joi.number().integer().min(1),
  SANDBOX_EGRESS: Joi.string().valid('proxy', 'open'),
  SANDBOX_DOCKER_RUNTIME: Joi.string()
    .pattern(/^[a-z][a-z0-9_.-]{0,63}$/)
    .allow(''),
  PROJECT_HOSTS_ALLOW: Joi.string().allow(''),
  TICK_MS: Joi.number(),
  REQUIREMENTS_TIMEOUT_MS: Joi.number(),
  RESEARCH_TIMEOUT_MS: Joi.number(),
  PLAN_TIMEOUT_MS: Joi.number(),
  BACKLOG_PLAN_TIMEOUT_MS: Joi.number(),
  IMPLEMENT_TIMEOUT_MS: Joi.number(),
  CODE_REVIEW_TIMEOUT_MS: Joi.number(),
  MERGE_REQUEST_TIMEOUT_MS: Joi.number(),
  PIPELINE_TIMEOUT_MS: Joi.number(),
  PIPELINE_START_TIMEOUT_MS: Joi.number(),
  AGENTS_PLAN: mainAgents(),
  AGENTS_IMPLEMENT: mainAgents(),
  AGENTS_REVIEW: mainAgents(),
  AGENTS_SUBTASK_PLAN: Joi.string().allow(''),
  AGENTS_SUBTASK_IMPLEMENT: Joi.string().allow(''),
  AGENTS_SUBTASK_REVIEW: Joi.string().allow(''),
  AGENTS_BACKLOG_PLAN: Joi.string().allow(''),
  AGENTS_READ: Joi.string().allow(''),
  READ_ROLES: Joi.string().allow(''),
  BACKLOG_CHAT_CONTEXT_SHARE: Joi.number().min(0).max(1),
  EPIC_EFFORT: Joi.string().valid('', ...EFFORTS),
  EPIC_REPLAN_EVERY_MERGE: Joi.boolean(),
  SPLIT: Joi.string().valid('auto', 'off'),
  SPLIT_MAX_TASKS: Joi.number().integer().min(1),
  RUNS_PARALLEL: Joi.number().integer().min(1),
  SUBTASKS_PARALLEL: Joi.number().integer().min(1),
  BACKLOG_PARALLEL: Joi.number().integer().min(1),
  SWARMLOOP_ENV_FILE: Joi.string().allow(''),
  SWARMLOOP_REGISTRY: Joi.string().allow(''),
  SWARMLOOP_VERSION: Joi.string().allow(''),
  SWARMLOOP_BUILD_VERSION: Joi.string().allow(''),
  SWARMLOOP_BUILD_REVISION: Joi.string().allow(''),
  SWARMLOOP_SOURCE_URL: Joi.string().allow(''),
  SWARMLOOP_UID: Joi.string().allow(''),
  GIT_AUTHOR_NAME: Joi.string().allow(''),
  GIT_AUTHOR_EMAIL: Joi.string().allow(''),
  SWARMLOOP_ROOT: Joi.string().allow('').optional(),
  SWARMLOOP_API_PORT: Joi.number(),
  SWARMLOOP_API_HOST: Joi.string(),
  SWARMLOOP_PUBLIC_URL: Joi.string().uri(),
  RENDERER_CDP_URL: Joi.string().uri(),
  SWARMLOOP_REPOS: Joi.string().allow(''),
  GITHUB_OAUTH_CLIENT_ID: Joi.string().allow(''),
  GITHUB_OAUTH_CLIENT_SECRET: Joi.string().allow(''),
  GITLAB_OAUTH_CLIENT_ID: Joi.string().allow(''),
  GITLAB_OAUTH_CLIENT_SECRET: Joi.string().allow(''),
  SWARMLOOP_ALLOW: Joi.string()
    .allow('')
    .custom((value: string) => {
      parseAllow(value);
      return value;
    }),
  SWARMLOOP_TOKEN: Joi.string().allow(''),
  SWARMLOOP_SECRET: Joi.string().allow(''),
  DATABASE_HOST: Joi.string(),
  DATABASE_PORT: Joi.number().integer().min(1),
  DATABASE_NAME: Joi.string(),
  DATABASE_USER: Joi.string(),
  DATABASE_PASSWORD: Joi.string().allow(''),
  DATABASE_PASSWORD_FILE: Joi.string().allow(''),
  DATABASE_POOL: Joi.number().integer().min(1),
}).messages({
  'any.only': '{{#label}} has unknown value {{#value}}',
});
