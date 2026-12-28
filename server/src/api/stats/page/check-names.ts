import { Injectable, Logger } from '@nestjs/common';
import { basename } from 'path';
import { resolveCheckoutPath } from '../../../config/agents/checkout-path';
import { AppConfig } from '../../../config/env/env';
import { checkNames } from '../../../environment/checks/check-names';
import { readEnvironmentConfig } from '../../../environment/project/config';
import { CheckoutRepository } from '../../../history/accounts/checkout.repository';
import { CheckCommandRepository } from '../../../history/commands/check-command.repository';
import { root } from '../../../history/files/run-paths';
import type { CheckoutEntity } from '../../../history/entities';

/** A check command and the count of its returns. */
interface CommandCount {
  name: string;
  count: number;
}

/** Reads the current names of a page's check commands: held, or read by `read`. A command with no current check is absent. */
export type NamesRead = (commands: string[], read: () => Promise<Map<string, string>>) => Promise<Map<string, string>>;

/** Reads the names straight from the database and the checkouts, when no held copy is kept. */
const READ_NAMES: NamesRead = (_commands, read) => read();

/** The folder of a checkout's path, the name `check_commands.repo` stores; null when the path cannot be resolved. */
function folderOf(checkout: CheckoutEntity, config: AppConfig): { path: string; folder: string } | null {
  try {
    const path = resolveCheckoutPath(root(config), config.env.CHECKOUTS_ROOT, checkout.name, checkout.path);
    return { path, folder: basename(path) };
  } catch {
    return null;
  }
}

/**
 * The Checks and CI names of the Stats page: a command takes the name its repository's committed project file gives its
 * check today, and commands that now name one check are summed into one row. Any other command keeps its own text.
 * Reads the stored names and the checkouts in one query each; the project's commands never run.
 */
@Injectable()
export class CheckNames {
  private readonly logger = new Logger(CheckNames.name);

  constructor(
    private readonly commands: CheckCommandRepository,
    private readonly checkouts: CheckoutRepository,
    private readonly config: AppConfig,
  ) {}

  /** The commands with their counts, each renamed to its current check where it has one, sorted by count then name. */
  async rename(checks: CommandCount[], hold: NamesRead = READ_NAMES): Promise<CommandCount[]> {
    if (checks.length === 0) return [];
    const commands = [...new Set(checks.map(({ name }) => name))].sort();
    const names = await hold(commands, () => this.currentNamesOf(commands));
    const sums = new Map<string, number>();
    for (const { name: command, count } of checks) {
      const name = names.get(command) ?? command;
      sums.set(name, (sums.get(name) ?? 0) + count);
    }
    return [...sums]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  }

  /** The commands that name a check today, each with that check's name; the others have none. */
  private async currentNamesOf(commands: string[]): Promise<Map<string, string>> {
    const stored = await this.commands.namesOfCommands(commands);
    const current = await this.currentNames(new Set([...stored.values()].map(({ repo }) => repo)));
    const names = new Map<string, string>();
    for (const command of commands) {
      const named = stored.get(command);
      if (named && current.get(named.repo)?.has(named.name)) names.set(command, named.name);
    }
    return names;
  }

  /** The current check names of each repository asked for, by folder name; a repository that cannot be read has none. */
  private async currentNames(repos: Set<string>): Promise<Map<string, Set<string>>> {
    const byFolder = new Map<string, { path: string; origin: string | null }>();
    for (const checkout of await this.checkouts.listCheckouts()) {
      const found = folderOf(checkout, this.config);
      if (found && !byFolder.has(found.folder))
        byFolder.set(found.folder, { path: found.path, origin: checkout.origin });
    }
    const names = new Map<string, Set<string>>();
    for (const repo of repos) {
      const checkout = byFolder.get(repo);
      if (checkout) names.set(repo, await this.namesIn(checkout.path, checkout.origin, repo));
    }
    return names;
  }

  /** The names the checks of a checkout's committed project file have now; empty when the file cannot be read. */
  private async namesIn(path: string, origin: string | null, repo: string): Promise<Set<string>> {
    try {
      const config = await readEnvironmentConfig(path, 'HEAD', origin);
      return new Set(config ? checkNames(config.checks) : []);
    } catch (error) {
      this.logger.warn(
        `the checks of ${repo} could not be read: ${error instanceof Error ? error.message : String(error)}`,
      );
      return new Set();
    }
  }
}
