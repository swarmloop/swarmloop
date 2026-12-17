import type { Effort } from '../steps/effort';
import type { LanguageCode } from './agent/languages';

/** One runtime, model and optional effort, as stored for a person and on a run. */
interface StoredAgent {
  runtime: string;
  model: string;
  effort?: string;
}

type StoredRoleLists = Partial<Record<'plan' | 'implement' | 'review', StoredAgent[]>>;

/** Ordered agent lists per tier and role. A list that is absent is the server default. */
export interface StoredAgents {
  main?: StoredRoleLists;
  subtask?: StoredRoleLists;
  /** The backlog's planner: the plan role only, which settings refuse to save for any other. */
  backlog?: StoredRoleLists;
}

/** What a person sets for their own runs. A key that is absent is "Use server default". */
export interface SettingsBody {
  agents?: StoredAgents;
  /** True when the person lets their agents use paid usage past their plan's limit. Off when absent. */
  paysPastLimit?: boolean;
  /** The language agents write in; English when absent. */
  language?: LanguageCode;
}

export type SettingSource = 'default' | '.env' | 'environment';

export interface ServerSetting {
  name: string;
  /** The heading of the block of defaults.env the setting is in. */
  group: string;
  secret: boolean;
  /** Where the value comes from. */
  source: SettingSource;
  /** The env value, or `set` / `not set` for a secret. */
  value: string;
  /** What the setting means, when it is worth saying. */
  description?: string;
}

/** What `GET /settings` and `PUT /settings` answer. */
export interface SettingsView {
  /** The person's own settings; empty for nobody signed in and for a person with none. */
  settings: SettingsBody;
  defaults: {
    /** Each agent as `runtime:model[:effort]`. */
    agents: Record<'main' | 'subtask', Record<'plan' | 'implement' | 'review', string[]>> & {
      backlog: { plan: string[] };
    };
    /** The level a first entry without an effort runs at, per tier and role: that of the first entry in defaults.env. */
    levels: Record<'main' | 'subtask', Record<'plan' | 'implement' | 'review', Effort>> & {
      backlog: { plan: Effort };
    };
  };
  /** The runtimes with a credential, each with env's models, then its priced models, and the levels per model. */
  runtimes: { runtime: string; models: string[]; efforts: Record<string, string[]> }[];
  /** Every runtime with a connection, and whether swarmloop can see its paid use past the plan's limit. */
  paidUse: { runtime: string; label: string; readsPaidUse: boolean }[];
  /** True when a runtime's price table could not be read: its list holds env's models only. */
  modelsLimited: boolean;
  server: ServerSetting[];
  /** The days a finished run keeps its files, null for never, and whether the signed-in person may change it. */
  retention: { days: 3 | 7 | 30 | null; canChange: boolean };
}
