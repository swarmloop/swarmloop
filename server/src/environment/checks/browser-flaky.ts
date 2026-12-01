import { checkRun } from '../project/config';
import type { CheckedRepo, EnvironmentInput } from '../project/types';
import { checkNames } from './check-names';
import { CHECKS_FAIL, withCommand, type FailureDeps } from './check-failures';

/** A browser check that failed earlier on the same files and passes now. */
export interface FlakyPass {
  repo: string;
  test: string;
  failedLog: string;
  passedLog: string;
}

interface FailRecord {
  command?: string;
  commands?: string[];
  fingerprint: string;
  logs?: Record<string, string>;
}

/**
 * The browser checks of a repository that passed now while the latest failure record lists them at the same
 * fingerprint. It reads the record only; nothing is run again.
 */
export async function flakyPasses(
  deps: Pick<FailureDeps, 'documents'>,
  input: EnvironmentInput,
  repo: CheckedRepo,
): Promise<FlakyPass[]> {
  const name = repo.prepared.record.repo;
  const stored = await deps.documents.latestBody(input.key, `${CHECKS_FAIL}:${name}`);
  const record = stored ? (JSON.parse(stored) as FailRecord) : null;
  if (!record || record.fingerprint !== repo.fingerprint) {
    return [];
  }
  const listed = record.commands ?? (record.command ? [record.command] : []);
  const entries = repo.prepared.record.config.checks ?? [];
  const names = checkNames(entries);
  return repo.rows.flatMap((row, at) => {
    const result = repo.results[at];
    const index = entries.findIndex((entry) => checkRun(entry) === row.command);
    const entry = entries[index];
    if (!result || result.exitCode !== 0 || !listed.includes(row.command)) {
      return [];
    }
    if (typeof entry === 'string' || entry?.browser !== true) {
      return [];
    }
    return [
      {
        repo: name,
        test: names[index],
        failedLog: record.logs?.[row.command] ?? '',
        passedLog: withCommand(row.command, result.tail),
      },
    ];
  });
}
