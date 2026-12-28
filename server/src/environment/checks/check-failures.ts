import type { Clock } from '../../core/clock';
import type { DocumentRepository } from '../../history/documents/document.repository';
import type { CheckedRepo, CheckFailure, CheckOutcome, EnvironmentInput, PreparedEnvironment } from '../project/types';

export const CHECKS_FAIL = 'checks_fail';

export interface FailureDeps {
  clock: Clock;
  documents: Pick<DocumentRepository, 'latestBody' | 'putDocument'>;
  fingerprint: (input: EnvironmentInput, prepared: PreparedEnvironment) => Promise<string>;
}

/** The tail of an output names its command, also when the output was long enough to push the command line out of it. */
export function withCommand(command: string, tail: string): string {
  return tail.startsWith(`$ ${command}`) ? tail : `$ ${command}\n${tail}`;
}

/** A failed command of a repository, with what it answered. */
type Failed = { command: string } & CheckOutcome;

/** The body of the services that did not build or start: said once for every check that needed them, with the first failure's tail. */
export function servicesFailureBody(repo: string, tail: string): string {
  return `${repo}: the project's services did not build or start, so the checks that need them did not run.\n${tail}`;
}

/**
 * One failure for each service (or compose file) that did not build or start, with every command that needed it, so
 * implement runs each one again. They are grouped by that name, never by the text of docker's output.
 */
function servicesFailures(name: string, failed: Failed[], repeated: Set<string>): CheckFailure[] {
  const groups = new Map<string, { tail: string; items: Failed[] }>();
  for (const item of failed) {
    if (item.servicesFailed === undefined) continue;
    const group = groups.get(item.servicesFailed) ?? { tail: item.tail, items: [] };
    group.items.push(item);
    groups.set(item.servicesFailed, group);
  }
  return [...groups.values()].map(({ tail, items }) => ({
    repo: name,
    body: servicesFailureBody(name, tail),
    repeated: items.some((item) => repeated.has(item.command))
      ? `${name}: the services failed again on unchanged files after a relaunch\n${tail}`
      : '',
    failed: items.map((item) => ({ repo: name, command: item.command, tail: item.tail, services: true })),
    services: true,
  }));
}

/** What went wrong in one repository: the services that did not start, then each failed command, and the files the commands changed. */
export async function failuresOf(
  deps: FailureDeps,
  input: EnvironmentInput,
  repo: CheckedRepo,
): Promise<CheckFailure[]> {
  const name = repo.prepared.record.repo;
  const failed: Failed[] = repo.rows.flatMap((row, at) => {
    const result = repo.results[at];
    return result && result.exitCode !== 0 ? [{ command: row.command, ...result }] : [];
  });
  const repeated = await recordFailures(
    deps,
    input,
    name,
    failed.map((item) => item.command),
    repo.fingerprint,
    Object.fromEntries(failed.map((item) => [item.command, item.tail])),
  );
  const failures: CheckFailure[] = [
    ...servicesFailures(name, failed, repeated),
    ...failed
      .filter((item) => item.servicesFailed === undefined)
      .map((item) => ({
        repo: name,
        body: [
          `${name}: required check failed (exit ${item.exitCode}):\n${withCommand(item.command, item.tail)}`,
          ...(item.files ? [item.files] : []),
        ].join('\n\n'),
        repeated: repeated.has(item.command)
          ? `${name}: ${item.command} failed again on unchanged files after a relaunch`
          : '',
        failed: [{ repo: name, command: item.command, tail: item.tail }],
      })),
  ];
  if ((await deps.fingerprint(input, repo.prepared)) !== repo.fingerprint) {
    failures.push({
      repo: name,
      body: `${name}: required checks changed project files. Review those changes and rerun the checks before completing implementation.`,
      repeated: '',
    });
  }
  return failures;
}

/** Records the failed commands of a repository. Returns the ones that failed before on the same files. */
async function recordFailures(
  deps: FailureDeps,
  input: EnvironmentInput,
  repo: string,
  commands: string[],
  fingerprint: string,
  logs: Record<string, string>,
): Promise<Set<string>> {
  if (commands.length === 0) {
    return new Set();
  }
  const stored = await deps.documents.latestBody(input.key, `${CHECKS_FAIL}:${repo}`);
  const last = stored ? (JSON.parse(stored) as { command?: string; commands?: string[]; fingerprint: string }) : null;
  const before = last?.fingerprint === fingerprint ? (last.commands ?? [last.command]) : [];
  await deps.documents.putDocument(
    input.run,
    `${CHECKS_FAIL}:${repo}`,
    JSON.stringify({
      command: commands[0],
      ...(commands.length > 1 ? { commands } : {}),
      fingerprint,
      logs,
      step: input.step,
      at: deps.clock.iso(),
    }),
  );
  return new Set(commands.filter((command) => before.includes(command)));
}
