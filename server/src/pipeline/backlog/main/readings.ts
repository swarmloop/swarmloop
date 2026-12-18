import { REASON } from '../../../contract/reasons/reason-words';
import { ENVIRONMENT_BUILD, type EnvironmentBuildFailure } from '../../../contract/states/environment-build';
import type { DocumentRepository } from '../../../history/documents/document.repository';
import type { RunEntity } from '../../../history/entities';
import { storedState } from '../../../history/run-state';
import type { RepositoryHost } from '../../../steps/shared/git-work/repository-host';
import { mainPasses, type MainReading } from '../scheduling/task-readiness';
import { tryNote } from '../try-note';

/** What a failed read of a main says: a host outage names its next try, any other reason names the next tick. */
function unreadable(error: unknown): MainReading {
  return { state: 'unreadable', note: tryNote(error) };
}

/** Reads the main of each repository that `cache` does not hold yet, as `person`, and keeps the readings in `cache`. */
export async function readMains(
  host: Pick<RepositoryHost, 'main'>,
  repositories: string[],
  person: string,
  cache: Map<string, MainReading>,
): Promise<void> {
  for (const repo of repositories) {
    if (cache.has(repo)) continue;
    try {
      cache.set(repo, await host.main(repo, person));
    } catch (error) {
      cache.set(repo, unreadable(error));
    }
  }
}

/**
 * Reads the mains a wake keys its rebase on. A merge of this tick leaves its repository marked pending with no head: that mark
 * holds the next merge, but a key built on it would name no commit, so the wake reads that main again.
 */
export async function readMainsToWake(
  host: Pick<RepositoryHost, 'main'>,
  repositories: string[],
  person: string,
  cache: Map<string, MainReading>,
): Promise<void> {
  for (const repo of repositories) {
    const reading = cache.get(repo);
    if (reading?.state === 'pending' && !('head' in reading && reading.head)) cache.delete(repo);
  }
  await readMains(host, repositories, person, cache);
}

/** What a task waits with for the main of a repository, or null when the main passes or the task repairs that main. */
export function mainWaitFor(repository: string, main: MainReading | undefined, fixesMainHere: boolean): string | null {
  if (fixesMainHere || mainPasses(main)) return null;
  const base = `waits for a green main of ${repository}`;
  const note = main && 'note' in main ? main.note : undefined;
  return note ? `${base}: ${note}` : base;
}

/** Whether the run waits on the main wait: for the fix of main, a task it depends on, or main's environment. */
export function waitsForMain(run: RunEntity): boolean {
  const { state, reason } = storedState(run);
  return state === 'waiting' && reason?.code === REASON.waitsForMain;
}

/** The head a passing main names; a main with no CI may name none, and then its state names the event. */
export function headOf(reading: MainReading | undefined): string {
  return (reading && 'head' in reading ? reading.head : null) || (reading?.state ?? '');
}

/** The environment build the run waits on, or null for a run that waits for its fix task or a green main. */
export async function brokenBuild(
  documents: Pick<DocumentRepository, 'latestBody'>,
  run: RunEntity,
): Promise<EnvironmentBuildFailure | null> {
  const body = await documents.latestBody(run.key, ENVIRONMENT_BUILD);
  return body ? (JSON.parse(body) as EnvironmentBuildFailure) : null;
}
