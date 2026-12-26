import type { AgentRunInput, AgentRunResult } from '../agent/run/runner';
import { optionalLimit, splitList, type SwarmloopEnv } from '../config/env/env';
import { shippedDefaults, validateSettings } from '../config/env/env.schema.spec-helpers';
import { result } from '../steps/plan/plan.step.spec-helpers';
import { PLAN_CHANGE, resultAnswer } from './result-answer';
import type { FakeAgentRunner } from './test-app';

/** What a default-only app takes from the harness and not from `defaults.env`: its own root, a free port, the token of the first admin and its database. */
export const ISOLATION_KEYS = [
  'SWARMLOOP_ROOT',
  'SWARMLOOP_API_PORT',
  'SWARMLOOP_TOKEN',
  'DATABASE_HOST',
  'DATABASE_PORT',
  'DATABASE_NAME',
  'DATABASE_USER',
  'DATABASE_PASSWORD',
  'DATABASE_POOL',
] as const;

/** Settings of `defaults.env` that `AppConfig` does not carry: sandbox and git settings that other code reads from the process. */
export const OUTSIDE_APP_CONFIG = [
  'PROJECT_HOSTS_ALLOW',
  'SWARMLOOP_ENV_FILE',
  'SWARMLOOP_REGISTRY',
  'SWARMLOOP_VERSION',
  'SWARMLOOP_UID',
  'GIT_AUTHOR_NAME',
  'GIT_AUTHOR_EMAIL',
] as const;

/** `defaults.env` parsed on its own and validated by the schema, then turned the way `AppConfig` turns it. */
export function expectedEnv(isolation: Pick<SwarmloopEnv, (typeof ISOLATION_KEYS)[number]>): Record<string, unknown> {
  const raw = shippedDefaults();
  const { value, error } = validateSettings({}, { abortEarly: false, convert: true });
  if (error) throw error;
  const validated = { ...(value as Record<string, unknown>) };
  for (const key of OUTSIDE_APP_CONFIG) delete validated[key];
  return {
    ...validated,
    STEP_USD_MAX: optionalLimit(raw.STEP_USD_MAX),
    STEP_TOKEN_MAX: optionalLimit(raw.STEP_TOKEN_MAX),
    CHECKS_PARALLEL: optionalLimit(raw.CHECKS_PARALLEL),
    AGENTS_PARALLEL: optionalLimit(raw.AGENTS_PARALLEL),
    RUNS_PARALLEL: optionalLimit(raw.RUNS_PARALLEL),
    // The retired retention value has no default: it reads as null until the environment gives one.
    LEGACY_RETAIN_DONE_DAYS: null,
    SWARMLOOP_REPOS: splitList(raw.SWARMLOOP_REPOS),
    ...isolation,
  };
}

/** A split answer: a result block with the contract and, for each task, its files, proof and description. */
export function tasksAnswer(tasks: { id: string; depends?: string[] }[]): string {
  return resultAnswer('Done.', {
    summary: ['checked'],
    change: PLAN_CHANGE,
    contract: [{ id: 'item-1', text: 'the field is called `split_on`', owner: 'a' }],
    tasks: tasks.map(({ id, depends = [] }) => ({
      id,
      title: `Task ${id}`,
      depends,
      files: [`${id}.ts`],
      proof: `${id}.spec.ts`,
      description: `Does ${id}.`,
      change: { type: 'feat', subject: `Do ${id}` },
    })),
  });
}

const COLUMN = { id: 'column' };
const API = { id: 'api', depends: ['column'] };

/** The answers of the planning agent in order: the plan and its check. The shipped epic effort asks for no second check. */
const PLANNING_ANSWERS = [tasksAnswer([COLUMN, API]), tasksAnswer([COLUMN, API, { id: 'ui', depends: ['api'] }])];

/** The agent of a split plan: each planning launch gets the next answer and is kept. The scripted steps get nothing. */
export class SplitPlanAgent implements FakeAgentRunner {
  readonly steps: string[] = [];
  readonly launches: AgentRunInput[] = [];

  run(step: string, input: AgentRunInput): Promise<AgentRunResult | undefined> {
    this.steps.push(step);
    if (step !== 'plan' && step !== 'plan-improve') return Promise.resolve(undefined);
    this.launches.push(input);
    return Promise.resolve(result(PLANNING_ANSWERS[this.launches.length - 1]));
  }
}
