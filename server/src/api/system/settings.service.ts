import { BadRequestException, ForbiddenException, Injectable } from '@nestjs/common';
import { StoredModels } from '../../agent/models/stored-models';
import {
  baseLevelOf,
  knownModels,
  missingCredential,
  namedAgentsFor,
  namedBacklogPlanAgents,
  parseAgent,
} from '../../config/agents/agents';
import { DefaultsLayout } from '../../config/defaults/layout';
import { AppConfig, type SwarmloopEnv } from '../../config/env/env';
import { rawEnv } from '../../config/env/process-env';
import { SettingSources } from '../../config/defaults/setting-sources';
import { PeopleService } from '../../auth/people/people.service';
import { PersonalCredentials } from '../../auth/tokens/personal-credentials.service';
import type { SettingsBody, StoredAgents } from '../../contract/api';
import type { ServerSetting, SettingsView } from '../../contract/views/settings';
import { isEffort, type Effort } from '../../contract/steps/effort';
import { isRetentionDays, RetentionSetting } from '../../history/accounts/retention-setting';
import { UserSettingRepository } from '../../history/accounts/user-setting.repository';
import { codeHostAdapters } from '../../integrations/code-host/adapters';
import { RUNTIME_NAMES, runtimeFor, type RuntimeName } from '../../integrations/agent-runtime/agent-runtime.registry';

const TIERS = ['main', 'subtask', 'backlog'] as const;
/** The role and the step whose agents are that role's list. */
const ROLE_STEPS = { plan: 'plan', implement: 'implement', review: 'code-review' } as const;
const ROLES = Object.keys(ROLE_STEPS) as (keyof typeof ROLE_STEPS)[];
/** The backlog's planner has the plan role only. */
const BACKLOG_ROLES = ['plan'] as const;

/** The settings that stay env only; defaults.env gives their order, groups and descriptions. */
export const SERVER_NAMES = [
  'SWARMLOOP_API_PORT',
  'SWARMLOOP_API_HOST',
  'SWARMLOOP_PUBLIC_URL',
  'SWARMLOOP_ROOT',
  'SWARMLOOP_REPOS',
  'SWARMLOOP_ALLOW',
  'MAX_RUN_USD',
  'STEP_USD_MAX',
  'STEP_TOKEN_MAX',
  'MAX_RETURNS',
  'MAX_PIPELINE_RETURNS',
  'MAX_LAUNCHES',
  'CHECKS_PARALLEL',
  'AGENTS_PARALLEL',
  'SUBTASKS_PARALLEL',
  'EPIC_REPLAN_EVERY_MERGE',
  'SPLIT_MAX_TASKS',
  'REQUIREMENTS_TIMEOUT_MS',
  'RESEARCH_TIMEOUT_MS',
  'PLAN_TIMEOUT_MS',
  'IMPLEMENT_TIMEOUT_MS',
  'CODE_REVIEW_TIMEOUT_MS',
  'MERGE_REQUEST_TIMEOUT_MS',
  'PIPELINE_TIMEOUT_MS',
  'PIPELINE_START_TIMEOUT_MS',
  'IDLE_TIMEOUT_MS',
  'STOP_GRACE_S',
  'LIMIT_COOLDOWN_MIN',
  'SANDBOX_EGRESS',
  'SANDBOX_DOCKER_RUNTIME',
  'MIN_FREE_GB',
  'SWARMLOOP_TOKEN',
  'SWARMLOOP_SECRET',
  ...codeHostAdapters().map((adapter) => adapter.clientEnvKeys.clientSecret),
] as const satisfies readonly (keyof SwarmloopEnv)[];

/** Server settings the sandbox reads straight from the process env; `SwarmloopEnv` does not carry them. */
export const PROCESS_ENV_NAMES = ['PROJECT_HOSTS_ALLOW'] as const;

const SECRET = /TOKEN$|SECRET$|API_KEY$/;

function refuse(reason: string): never {
  throw new BadRequestException(reason);
}

@Injectable()
export class SettingsService {
  constructor(
    private readonly config: AppConfig,
    private readonly stored: UserSettingRepository,
    private readonly storedModels: StoredModels,
    private readonly credentials: PersonalCredentials,
    private readonly sources: SettingSources,
    private readonly layout: DefaultsLayout,
    private readonly retention: RetentionSetting,
    private readonly people: PeopleService,
  ) {}

  async view(actor: string | null): Promise<SettingsView> {
    const login = actor;
    const { runtimes, limited } = await this.models(login);
    const settings = login ? ((await this.stored.read(login)) ?? {}) : {};
    return {
      settings,
      defaults: { agents: this.defaultAgents(), levels: this.defaultLevels() },
      runtimes,
      paidUse: this.paidUse(),
      modelsLimited: limited,
      server: this.serverSettings(),
      retention: { days: await this.retention.days(), canChange: login ? await this.people.isAdmin(login) : false },
    };
  }

  /** Stores the retention days for an admin: 3, 7, 30 or null for never. Anyone else is refused. */
  async saveRetention(actor: string | null, body: unknown): Promise<SettingsView> {
    if (!actor || !(await this.people.isAdmin(actor))) {
      throw new ForbiddenException('only an admin can change the retention');
    }
    const days = (body as { days?: unknown } | null)?.days;
    if (!isRetentionDays(days)) {
      refuse('days must be 3, 7, 30 or null for never');
    }
    await this.retention.set(days);
    return this.view(actor);
  }

  /** Every runtime with a connection, with whether swarmloop can see its paid use past the plan's limit. */
  private paidUse(): SettingsView['paidUse'] {
    return RUNTIME_NAMES.flatMap((name) => {
      const runtime = runtimeFor(name);
      return runtime.connection
        ? [{ runtime: name, label: runtime.connection.label, readsPaidUse: runtime.readsPaidUse }]
        : [];
    });
  }

  /** The server's settings in the order of defaults.env, each with its group and description from that file. */
  private serverSettings(): ServerSetting[] {
    const env = this.config.env;
    const shown = new Set<string>([...SERVER_NAMES, ...PROCESS_ENV_NAMES]);
    return this.layout.groups.flatMap((group) =>
      group.settings
        .filter(({ name }) => shown.has(name))
        .map(({ name, description }) => {
          const value = String((name in env ? env[name as keyof SwarmloopEnv] : rawEnv()[name]) ?? '');
          const secret = SECRET.test(name);
          return {
            name,
            group: group.name,
            secret,
            source: this.sources.get(name) ?? 'default',
            value: secret ? (value === '' ? 'not set' : 'set') : value,
            ...(description ? { description } : {}),
          };
        }),
    );
  }

  /** Checks the whole body, then replaces the person's settings. A refused body changes nothing. */
  async save(login: string, body: unknown): Promise<SettingsView> {
    const settings = await this.validate(body, login);
    await this.stored.save(login, settings);
    return this.view(login);
  }

  private defaultLevels(): SettingsView['defaults']['levels'] {
    const levelsOf = (tier: 'main' | 'subtask') =>
      Object.fromEntries(ROLES.map((role) => [role, baseLevelOf(role, tier)])) as Record<
        keyof typeof ROLE_STEPS,
        Effort
      >;
    return {
      main: levelsOf('main'),
      subtask: levelsOf('subtask'),
      backlog: { plan: baseLevelOf('plan', 'backlog') },
    };
  }

  private defaultAgents(): SettingsView['defaults']['agents'] {
    const env = this.config.env;
    const listOf = (parentRunId: number | null) =>
      Object.fromEntries(
        ROLES.map((role) => [
          role,
          namedAgentsFor(env, { parentRunId }, ROLE_STEPS[role]).map(
            (agent) => `${agent.runtime}:${agent.model}${agent.effort ? `:${agent.effort}` : ''}`,
          ),
        ]),
      ) as Record<keyof typeof ROLE_STEPS, string[]>;
    const backlog = namedBacklogPlanAgents(env).map(
      (agent) => `${agent.runtime}:${agent.model}${agent.effort ? `:${agent.effort}` : ''}`,
    );
    return { main: listOf(null), subtask: listOf(1), backlog: { plan: backlog } };
  }

  /** Per connected runtime: the models env names, then its priced models, and the levels of each. Limited when a table could not be read. */
  private async models(login: string | null): Promise<{ runtimes: SettingsView['runtimes']; limited: boolean }> {
    const env = this.config.env;
    const named = knownModels(env);
    let limited = false;
    const runtimes = await Promise.all(
      (await this.connected(login)).map(async (runtime) => {
        const priced = Object.keys(await this.storedModels.prices(runtime));
        limited ||= priced.length === 0;
        const models = [...new Set([...(named[runtime] ?? []), ...priced])];
        const levels = models.map((model): [string, string[]] => [model, [...runtimeFor(runtime).efforts(model)]]);
        return { runtime, models, efforts: Object.fromEntries(levels.filter(([, found]) => found.length > 0)) };
      }),
    );
    return { runtimes, limited };
  }

  /** The runtimes the person has a credential for: their own connection, else the server's env. */
  private async connected(login: string | null): Promise<RuntimeName[]> {
    const found = await Promise.all(
      RUNTIME_NAMES.map(async (runtime) =>
        (await this.credentials.runtimeCredential(runtime, login)) ? runtime : null,
      ),
    );
    return found.filter((runtime) => runtime !== null);
  }

  private async validate(body: unknown, login: string): Promise<SettingsBody> {
    const given = this.record(body, 'settings');
    this.onlyKeys(given, ['agents', 'paysPastLimit'], 'settings');
    const settings: SettingsBody = {};
    if (given.agents !== undefined) {
      settings.agents = await this.validateAgents(given.agents, login);
    }
    if (given.paysPastLimit !== undefined) {
      if (typeof given.paysPastLimit !== 'boolean') {
        refuse('paysPastLimit must be true or false');
      }
      settings.paysPastLimit = given.paysPastLimit;
    }
    return settings;
  }

  private async validateAgents(value: unknown, login: string): Promise<StoredAgents> {
    const tiers = this.record(value, 'agents');
    this.onlyKeys(tiers, TIERS, 'agents');
    const agents: StoredAgents = {};
    const { runtimes } = await this.models(login);
    for (const tier of TIERS) {
      if (tiers[tier] === undefined) {
        continue;
      }
      const roles = this.record(tiers[tier], `agents.${tier}`);
      const allowed = tier === 'backlog' ? BACKLOG_ROLES : ROLES;
      this.onlyKeys(roles, allowed, `agents.${tier}`);
      agents[tier] = Object.fromEntries(
        allowed
          .filter((role) => roles[role] !== undefined)
          .map((role) => [role, this.validateList(roles[role], role, runtimes)]),
      );
    }
    return agents;
  }

  private validateList(
    list: unknown,
    role: string,
    runtimes: SettingsView['runtimes'],
  ): { runtime: string; model: string; effort?: string }[] {
    if (!Array.isArray(list) || list.length === 0) {
      refuse(`the agents of ${role} must be a non-empty list; leave the role out to use the server default`);
    }
    return list.map((item: unknown) => {
      const entry = this.record(item, `an agent of ${role}`);
      const { runtime, model, effort } = entry;
      const name = RUNTIME_NAMES.find((candidate) => candidate === runtime);
      if (!name || typeof model !== 'string') {
        refuse(`an agent of ${role} needs a known runtime and a model`);
      }
      const offered = runtimes.find((candidate) => candidate.runtime === name);
      if (!offered) {
        refuse(`agent ${name}:${model} of ${role} has no credential: ${missingCredential(name)}`);
      }
      if (!offered.models.includes(model)) {
        refuse(`agent ${name}:${model} of ${role} has an unknown model for ${name}`);
      }
      if (effort === undefined) {
        return { runtime: name, model };
      }
      if (typeof effort !== 'string' || !isEffort(effort)) {
        refuse(`agent ${name}:${model} of ${role} has an unknown effort`);
      }
      try {
        parseAgent(role, `${name}:${model}:${effort}`);
      } catch (error) {
        refuse(error instanceof Error ? error.message : String(error));
      }
      return { runtime: name, model, effort };
    });
  }

  private record(value: unknown, what: string): Record<string, unknown> {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      refuse(`${what} must be an object`);
    }
    return value as Record<string, unknown>;
  }

  private onlyKeys(value: Record<string, unknown>, allowed: readonly string[], what: string): void {
    const extra = Object.keys(value).find((key) => !allowed.includes(key));
    if (extra !== undefined) {
      refuse(`${what} has an unknown key "${extra}"`);
    }
  }
}
