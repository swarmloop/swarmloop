import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { RUNTIME_NAMES, runtimeFor } from '../../integrations/agent-runtime/agent-runtime.registry';
import { issueTrackerAdapters } from '../../integrations/issue-tracker/issue-tracker.registry';
import { optionalLimit } from './env';
import { ISSUE_TRACKER_ENV_KEYS, RUNTIME_ENV_KEYS } from './env.schema';
import { compileWith, shippedDefaults, validateSettings } from './env.schema.spec-helpers';

const complete = {
  REQUIREMENTS_VIA: 'agent',
  ISSUE_TRACKER: 'jira',
  JIRA_BASE_URL: '',
  JIRA_EMAIL: '',
  JIRA_API_TOKEN: '',
  GITLAB_BASE_URL: '',
  GITLAB_TOKEN: '',
  GITHUB_BASE_URL: '',
  GITHUB_TOKEN: '',
  CURSOR_API_KEY: '',
  ANTHROPIC_API_KEY: '',
  MAX_RETURNS: 3,
  MAX_PIPELINE_RETURNS: 6,
  MAX_LAUNCHES: 3,
  STOP_GRACE_S: 10,
  RECONCILE_MS: 60_000,
  MERGE_WATCH_MIN: 5,
  MAX_RUN_USD: 50,
  IDLE_TIMEOUT_MS: 900_000,
  TICK_MS: 15_000,
  REQUIREMENTS_TIMEOUT_MS: 600_000,
  RESEARCH_TIMEOUT_MS: 900_000,
  PLAN_TIMEOUT_MS: 1_200_000,
  IMPLEMENT_TIMEOUT_MS: 5_400_000,
  CODE_REVIEW_TIMEOUT_MS: 900_000,
  MERGE_REQUEST_TIMEOUT_MS: 600_000,
  PIPELINE_TIMEOUT_MS: 1_800_000,
  PIPELINE_START_TIMEOUT_MS: 180_000,
  AGENTS_PLAN: 'cursor:grok-4.7-high',
  AGENTS_IMPLEMENT: 'cursor:grok-4.7-high',
  AGENTS_REVIEW: 'cursor:grok-4.7-high',
  SWARMLOOP_API_PORT: 3920,
  SWARMLOOP_API_HOST: '127.0.0.1',
};

describe('env schema', () => {
  it('matches the complete shipped configuration without launch settings or an optional env file', async () => {
    const config = await compileWith();
    const rawOnly = new Set([
      'SWARMLOOP_ENV_FILE',
      'SWARMLOOP_REGISTRY',
      'SWARMLOOP_VERSION',
      'SWARMLOOP_UID',
      'GIT_AUTHOR_NAME',
      'GIT_AUTHOR_EMAIL',
      'PROJECT_HOSTS_ALLOW',
    ]);
    const optionalLimits = new Set([
      'STEP_USD_MAX',
      'STEP_TOKEN_MAX',
      'CHECKS_PARALLEL',
      'AGENTS_PARALLEL',
      'RUNS_PARALLEL',
    ]);
    // The retired retention value has no default: it reads as null until an installation's environment gives one.
    const legacy = { LEGACY_RETAIN_DONE_DAYS: null };
    const expected = Object.fromEntries(
      Object.entries(shippedDefaults())
        .filter(([key]) => !rawOnly.has(key))
        .map(([key, value]) => {
          if (optionalLimits.has(key)) return [key, value === '' ? null : Number(value)];
          if (key === 'SWARMLOOP_ROOT') return [key, value || undefined];
          if (key === 'SWARMLOOP_REPOS')
            return [
              key,
              value
                .split(',')
                .map((part) => part.trim())
                .filter(Boolean),
            ];
          if (value === 'true' || value === 'false') return [key, value === 'true'];
          return [key, /^\d+(\.\d+)?$/.test(value) ? Number(value) : value];
        }),
    );
    expect(config.env).toEqual({ ...expected, ...legacy });
  });

  it('treats a blank spend cap as unlimited and zero as a cap', () => {
    expect(optionalLimit('')).toBeNull();
    expect(optionalLimit(undefined)).toBeNull();
    expect(optionalLimit(0)).toBe(0);
    expect(optionalLimit('25')).toBe(25);
  });

  it('ships the backlog planner turn limit and the chat context share, and refuses a share above 1', async () => {
    const { env } = await compileWith(complete);
    expect(env).toMatchObject({ BACKLOG_PLAN_TIMEOUT_MS: 3_600_000, BACKLOG_CHAT_CONTEXT_SHARE: 0.5 });
    const { error } = validateSettings({ ...complete, BACKLOG_CHAT_CONTEXT_SHARE: 1.5 }, { convert: true });
    expect(error?.message).toMatch(/BACKLOG_CHAT_CONTEXT_SHARE/);
  });

  it('names a missing variable', () => {
    const { error } = validateSettings({ ...complete, MAX_RETURNS: undefined }, { abortEarly: false, convert: true });
    expect(error).toBeUndefined();
    expect(validateSettings({ MAX_RETURNS: undefined }).value.MAX_RETURNS).toBe(Number(shippedDefaults().MAX_RETURNS));
  });

  it('a missing or empty AGENTS_PLAN is a start-up error naming it', () => {
    for (const AGENTS_PLAN of [undefined, '']) {
      const { error } = validateSettings({ ...complete, AGENTS_PLAN }, { abortEarly: false, convert: true });
      if (AGENTS_PLAN === undefined) {
        expect(error).toBeUndefined();
      } else {
        expect(error?.message).toContain('AGENTS_PLAN is missing: set it as in defaults.env');
      }
    }
  });

  it('names an unknown provider value', () => {
    const { error } = validateSettings({ ...complete, ISSUE_TRACKER: 'github' }, { abortEarly: false, convert: true });
    expect(error?.message).toContain('ISSUE_TRACKER');
    expect(error?.message).toContain('github');
  });

  it('keeps the values from the file and names a missing limit', () => {
    const { error, value } = validateSettings(complete, { abortEarly: false, convert: true });
    expect(error).toBeUndefined();
    expect(value.MAX_PIPELINE_RETURNS).toBe(6);
    expect(value.AGENTS_PLAN).toBe('cursor:grok-4.7-high');
    const missing = validateSettings(
      { ...complete, MAX_PIPELINE_RETURNS: undefined },
      { abortEarly: false, convert: true },
    );
    expect(missing.error).toBeUndefined();
    expect(missing.value.MAX_PIPELINE_RETURNS).toBe(Number(shippedDefaults().MAX_PIPELINE_RETURNS));
  });

  it('keeps a bare env valid and names a bad SWARMLOOP_ALLOW entry', () => {
    const bare = validateSettings(complete, { abortEarly: false, convert: true });
    expect(bare.error).toBeUndefined();
    expect(bare.value).toMatchObject({
      SWARMLOOP_ALLOW: '',
      SWARMLOOP_TOKEN: '',
      SWARMLOOP_SECRET: '',
      GITHUB_OAUTH_CLIENT_ID: '',
    });
    const good = validateSettings({ ...complete, SWARMLOOP_ALLOW: 'github:Ann, gitlab-group:team/dev' });
    expect(good.error).toBeUndefined();
    const bad = validateSettings({ ...complete, SWARMLOOP_ALLOW: 'github:ann,twitter:bob' }, { convert: true });
    expect(bad.error?.message).toContain('twitter:bob');
  });

  it('defaults the disk and docker settings and ignores the retired retention value', () => {
    const { value } = validateSettings(complete, { abortEarly: false, convert: true });
    expect(value).toMatchObject({ MIN_FREE_GB: 10, DOCKER_PRUNE: true, MERGE_WATCH_MIN: 5 });
    expect(value.RETAIN_DONE_DAYS).toBeUndefined();
    const off = validateSettings({ ...complete, DOCKER_PRUNE: 'false' }, { convert: true });
    expect(off.value.DOCKER_PRUNE).toBe(false);
  });

  it('defaults the renderer address to its fixed one and rejects a value that is not a URL', () => {
    const { value } = validateSettings(complete, { abortEarly: false, convert: true });
    expect(value.RENDERER_CDP_URL).toBe('http://198.19.0.3:9222');
    const bad = validateSettings({ ...complete, RENDERER_CDP_URL: 'renderer' }, { convert: true });
    expect(bad.error?.message).toContain('RENDERER_CDP_URL');
  });

  it('defaults the memory reserve to 2 GB and rejects negative values', () => {
    const { value } = validateSettings(complete, { abortEarly: false, convert: true });
    expect(value.RESERVE_MEMORY_GB).toBe(2);
    const set = validateSettings({ ...complete, RESERVE_MEMORY_GB: '4' }, { convert: true });
    expect(set.value.RESERVE_MEMORY_GB).toBe(4);
    const badMemory = validateSettings({ ...complete, RESERVE_MEMORY_GB: -1 }, { convert: true });
    expect(badMemory.error?.message).toContain('RESERVE_MEMORY_GB');
  });

  it('defaults the provider limit cooldown to 60 minutes and rejects zero', () => {
    const { value } = validateSettings(complete, { abortEarly: false, convert: true });
    expect(value.LIMIT_COOLDOWN_MIN).toBe(60);
    const bad = validateSettings({ ...complete, LIMIT_COOLDOWN_MIN: 0 }, { convert: true });
    expect(bad.error?.message).toContain('LIMIT_COOLDOWN_MIN');
  });

  it('defaults EPIC_REPLAN_EVERY_MERGE to true, accepts false and rejects other words', () => {
    expect(validateSettings(complete, { convert: true }).value.EPIC_REPLAN_EVERY_MERGE).toBe(true);
    expect(
      validateSettings({ ...complete, EPIC_REPLAN_EVERY_MERGE: 'false' }, { convert: true }).value
        .EPIC_REPLAN_EVERY_MERGE,
    ).toBe(false);
    const bad = validateSettings({ ...complete, EPIC_REPLAN_EVERY_MERGE: 'sometimes' }, { convert: true });
    expect(bad.error?.message).toContain('EPIC_REPLAN_EVERY_MERGE');
  });

  it('defaults EPIC_EFFORT to high, allows it empty and rejects any other word', () => {
    expect(validateSettings(complete, { convert: true }).value.EPIC_EFFORT).toBe('high');
    expect(validateSettings({ ...complete, EPIC_EFFORT: '' }, { convert: true }).value.EPIC_EFFORT).toBe('');
    expect(validateSettings({ ...complete, EPIC_EFFORT: 'max' }, { convert: true }).error).toBeUndefined();
    const bad = validateSettings({ ...complete, EPIC_EFFORT: 'extreme' }, { convert: true });
    expect(bad.error?.message).toContain('EPIC_EFFORT');
  });

  it('defaults LOOP_REPEAT to 4 and rejects zero', () => {
    const { value } = validateSettings(complete, { abortEarly: false, convert: true });
    expect(value.LOOP_REPEAT).toBe(4);
    const bad = validateSettings({ ...complete, LOOP_REPEAT: 0 }, { convert: true });
    expect(bad.error?.message).toContain('LOOP_REPEAT');
  });

  it('provides the validated env through AppConfig', async () => {
    const config = await compileWith(complete);
    expect(config.env).toMatchObject({
      AGENTS_PLAN: 'cursor:grok-4.7-high',
      SWARMLOOP_API_PORT: 3920,
    });
  });

  it('defaults the public URL and reads SWARMLOOP_REPOS as a trimmed list', async () => {
    const config = await compileWith(complete);
    expect(config.env.SWARMLOOP_PUBLIC_URL).toBe('http://127.0.0.1:3921');
    expect(config.env.SWARMLOOP_REPOS).toEqual([]);
    const narrowed = await compileWith({ ...complete, SWARMLOOP_REPOS: ' api, web ,,' });
    expect(narrowed.env.SWARMLOOP_REPOS).toEqual(['api', 'web']);
  });

  it('reads an empty step token limit as no cap', async () => {
    const config = await compileWith({ ...complete, STEP_TOKEN_MAX: '' });
    expect(config.env.STEP_TOKEN_MAX).toBeNull();
  });

  it.each(['CHECKS_PARALLEL', 'AGENTS_PARALLEL', 'RUNS_PARALLEL'])(
    '%s is empty by default, holds a set whole number and rejects zero',
    async (key) => {
      expect((await compileWith({ ...complete, [key]: '' })).env).toMatchObject({ [key]: null });
      expect(validateSettings({ ...complete, [key]: '5' }, { convert: true }).value[key]).toBe(5);
      expect(validateSettings({ ...complete, [key]: '0' }, { convert: true }).error?.message).toContain(key);
    },
  );

  it('accepts codex with both keys empty', () => {
    const { error, value } = validateSettings(
      {
        ...complete,
        AGENTS_PLAN: 'codex:gpt-6.1-sol',
        AGENTS_IMPLEMENT: 'codex:gpt-6.1-sol',
        AGENTS_REVIEW: 'codex:gpt-6.1-sol',
      },
      { abortEarly: false, convert: true },
    );
    expect(error).toBeUndefined();
    expect(value.CODEX_AUTH).toBe('');
    expect(value.CODEX_API_KEY).toBe('');
  });

  it('reads the main agent lists and leaves the subtask lists empty by default', async () => {
    const plain = await compileWith(complete);
    expect(plain.env).toMatchObject({
      AGENTS_PLAN: 'cursor:grok-4.7-high',
      AGENTS_IMPLEMENT: 'cursor:grok-4.7-high',
      AGENTS_REVIEW: 'cursor:grok-4.7-high',
      AGENTS_SUBTASK_PLAN: shippedDefaults().AGENTS_SUBTASK_PLAN,
      AGENTS_SUBTASK_IMPLEMENT: shippedDefaults().AGENTS_SUBTASK_IMPLEMENT,
      AGENTS_SUBTASK_REVIEW: shippedDefaults().AGENTS_SUBTASK_REVIEW,
      AGENTS_BACKLOG_PLAN: shippedDefaults().AGENTS_BACKLOG_PLAN,
      AGENTS_READ: 'claude:claude-haiku-5-5:medium',
      READ_ROLES: 'backlog,research,plan,plan-improve,plan-answers',
    });
    const listed = await compileWith({
      ...complete,
      AGENTS_PLAN: 'claude:opus, codex:gpt',
      AGENTS_SUBTASK_IMPLEMENT: 'cursor:grok-4.7-high',
    });
    expect(listed.env.AGENTS_PLAN).toBe('claude:opus, codex:gpt');
    expect(listed.env.AGENTS_SUBTASK_IMPLEMENT).toBe('cursor:grok-4.7-high');
  });

  it('still loads an old file with MODEL_RESEARCH and warns that it was never read', async () => {
    const warnings: string[] = [];
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation((message: unknown) => {
      warnings.push(String(message));
    });
    try {
      await compileWith(complete);
      expect(warnings).toEqual([]);
      const config = await compileWith({ ...complete, MODEL_RESEARCH: 'grok-4.7-high' });
      expect(config.env.AGENTS_PLAN).toBe('cursor:grok-4.7-high');
      expect(warnings).toEqual([expect.stringContaining('MODEL_RESEARCH is set but was never read')]);
    } finally {
      warn.mockRestore();
    }
  });

  it('RUNTIME=cursor and MODEL_PLAN=x change nothing and produce one warning naming both', async () => {
    const warnings: string[] = [];
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation((message: unknown) => {
      warnings.push(String(message));
    });
    try {
      const plain = await compileWith(complete);
      expect(warnings).toEqual([]);
      const old = await compileWith({ ...complete, RUNTIME: 'cursor', MODEL_PLAN: 'x' });
      expect(old.env).toEqual(plain.env);
      expect(warnings).toHaveLength(1);
      const text = warnings[0];
      expect(text).toContain(
        'RUNTIME and MODEL_PLAN are no longer read: the agents are AGENTS_PLAN, AGENTS_IMPLEMENT and AGENTS_REVIEW',
      );
      expect(text).not.toContain('MODEL_IMPLEMENT');
    } finally {
      warn.mockRestore();
    }
  });

  it('MAX_AGENT_CALLS and MAX_RUN_TOKENS change nothing and produce one warning naming both and MAX_RUN_USD', async () => {
    const warnings: string[] = [];
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation((message: unknown) => {
      warnings.push(String(message));
    });
    try {
      const plain = await compileWith(complete);
      expect(warnings).toEqual([]);
      const old = await compileWith({ ...complete, MAX_AGENT_CALLS: '100', MAX_RUN_TOKENS: '5000' });
      expect(old.env).toEqual(plain.env);
      expect(warnings).toEqual([
        'MAX_AGENT_CALLS and MAX_RUN_TOKENS are no longer read: a run has one budget, MAX_RUN_USD',
      ]);
    } finally {
      warn.mockRestore();
    }
  });

  it('SUBTASKS_PARALLEL and BACKLOG_PARALLEL change nothing and produce one warning naming both and RUNS_PARALLEL', async () => {
    const warnings: string[] = [];
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation((message: unknown) => {
      warnings.push(String(message));
    });
    try {
      const plain = await compileWith(complete);
      expect(warnings).toEqual([]);
      const old = await compileWith({ ...complete, SUBTASKS_PARALLEL: '3', BACKLOG_PARALLEL: '3' });
      expect(old.env).toEqual(plain.env);
      expect(warnings).toEqual([
        'SUBTASKS_PARALLEL and BACKLOG_PARALLEL are no longer read: RUNS_PARALLEL bounds every run on the server',
      ]);
    } finally {
      warn.mockRestore();
    }
  });

  it('a lone BACKLOG_PARALLEL produces one warning naming only it', async () => {
    const warnings: string[] = [];
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation((message: unknown) => {
      warnings.push(String(message));
    });
    try {
      await compileWith({ ...complete, BACKLOG_PARALLEL: '3' });
      expect(warnings).toEqual(['BACKLOG_PARALLEL is no longer read: RUNS_PARALLEL bounds every run on the server']);
    } finally {
      warn.mockRestore();
    }
  });

  it('AGENTS_BACKLOG_READ changes nothing and produces one warning naming AGENTS_READ and READ_ROLES', async () => {
    const warnings: string[] = [];
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation((message: unknown) => {
      warnings.push(String(message));
    });
    try {
      const plain = await compileWith(complete);
      expect(warnings).toEqual([]);
      const old = await compileWith({ ...complete, AGENTS_BACKLOG_READ: 'claude:claude-haiku-5-5' });
      expect(old.env).toEqual(plain.env);
      expect(warnings).toEqual([
        'AGENTS_BACKLOG_READ is no longer read: the reader list is AGENTS_READ and READ_ROLES names the roles that get it',
      ]);
    } finally {
      warn.mockRestore();
    }
  });

  it('RECOVER_WAIT_MS changes nothing and produces one warning that the containers are ended at once', async () => {
    const warnings: string[] = [];
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation((message: unknown) => {
      warnings.push(String(message));
    });
    try {
      const plain = await compileWith(complete);
      expect(warnings).toEqual([]);
      const old = await compileWith({ ...complete, RECOVER_WAIT_MS: '600000' });
      expect(old.env).toEqual(plain.env);
      expect(warnings).toEqual([
        'RECOVER_WAIT_MS is no longer read: after a restart the server ends the containers it left at once and starts the step again',
      ]);
    } finally {
      warn.mockRestore();
    }
  });

  it('keeps JIRA_PROJECTS optional and empty by default', async () => {
    const config = await compileWith(complete);
    expect(config.env.JIRA_PROJECTS).toBe('');
  });

  it('keeps the defaults for values the file leaves out', async () => {
    const { MAX_PIPELINE_RETURNS: _omitted, ...withoutDefaults } = complete;
    const config = await compileWith(withoutDefaults);
    expect(config.env.MAX_PIPELINE_RETURNS).toBe(6);
    expect(config.env.CLAUDE_CODE_OAUTH_TOKEN).toBe('');
  });

  it('takes the model keys and the Jira connection as empty when they are not in .env', () => {
    const keys = ['CURSOR_API_KEY', 'ANTHROPIC_API_KEY', 'JIRA_BASE_URL', 'JIRA_EMAIL', 'JIRA_API_TOKEN'];
    const without = Object.fromEntries(Object.entries(complete).filter(([name]) => !keys.includes(name)));
    const { error, value } = validateSettings(without, { abortEarly: false, convert: true });
    expect(error).toBeUndefined();
    expect(keys.map((name) => value[name])).toEqual(['', '', '', '', '']);
  });

  it('lists the runtime and tracker keys the adapters read', () => {
    expect(RUNTIME_NAMES.flatMap((name) => runtimeFor(name).credentialNames).sort()).toEqual(
      [...RUNTIME_ENV_KEYS].sort(),
    );
    expect(
      issueTrackerAdapters()
        .flatMap((adapter) => adapter.envKeys)
        .sort(),
    ).toEqual([...ISSUE_TRACKER_ENV_KEYS].sort());
  });

  it('reads the runtime and Jira values that are set', async () => {
    const config = await compileWith({
      ...complete,
      CURSOR_API_KEY: 'cursor-key',
      CODEX_AUTH: 'codex-auth',
      JIRA_BASE_URL: 'https://corp.atlassian.net',
      JIRA_PROJECTS: 'PROJ',
    });
    expect(config.env).toMatchObject({
      CURSOR_API_KEY: 'cursor-key',
      CODEX_AUTH: 'codex-auth',
      JIRA_BASE_URL: 'https://corp.atlassian.net',
      JIRA_PROJECTS: 'PROJ',
    });
  });

  it('fails bootstrap when a variable is missing', async () => {
    const config = await compileWith({ REQUIREMENTS_VIA: 'agent', ISSUE_TRACKER: 'jira' });
    expect(config.env.AGENTS_PLAN).toBe(shippedDefaults().AGENTS_PLAN);
    await expect(compileWith({ AGENTS_PLAN: '' })).rejects.toThrow(/AGENTS_PLAN/);
  });
});

describe('split settings', () => {
  it('SPLIT defaults to off and SPLIT_MAX_TASKS to 12', () => {
    const { error, value } = validateSettings(complete, { abortEarly: false, convert: true });
    expect(error).toBeUndefined();
    expect(value).toMatchObject({ SPLIT: 'auto', SPLIT_MAX_TASKS: 48 });
  });

  it('rejects a SPLIT value other than auto or off', () => {
    expect(validateSettings({ ...complete, SPLIT: 'auto' }, { convert: true }).value.SPLIT).toBe('auto');
    const bad = validateSettings({ ...complete, SPLIT: 'on' }, { convert: true });
    expect(bad.error?.message).toContain('SPLIT');
  });

  it('reads the DATABASE_* keys with their shipped defaults and checks the port and pool', () => {
    expect(validateSettings(complete, { convert: true }).value).toMatchObject({
      DATABASE_HOST: 'postgres',
      DATABASE_PORT: 5432,
      DATABASE_NAME: 'swarmloop',
      DATABASE_USER: 'swarmloop',
      DATABASE_PASSWORD: '',
      DATABASE_PASSWORD_FILE: '',
      DATABASE_POOL: 10,
    });
    expect(validateSettings({ ...complete, DATABASE_PORT: '0' }, { convert: true }).error?.message).toContain(
      'DATABASE_PORT',
    );
    expect(validateSettings({ ...complete, DATABASE_POOL: '0' }, { convert: true }).error?.message).toContain(
      'DATABASE_POOL',
    );
  });
});
