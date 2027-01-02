import type { SettingsBody } from '../contract/api';
import { RunSettings } from '../history/accounts/run-settings';

/**
 * A `RunSettings` over stored settings by login and the starters of parent runs by id, with no database: what a launch
 * to come reads for a run. With no arguments nobody has saved a choice, so the server's defaults hold.
 */
export function runSettingsOf(
  saved: Record<string, SettingsBody> = {},
  parents: Record<number, string | null> = {},
): RunSettings {
  const runs = { startedByOf: async (ids: number[]) => new Map(ids.map((id) => [id, parents[id] ?? null])) };
  const settings = {
    readMany: async (logins: string[]) =>
      new Map(logins.flatMap((login) => (saved[login] ? [[login, saved[login]] as const] : []))),
  };
  return new RunSettings(runs as never, settings as never);
}
