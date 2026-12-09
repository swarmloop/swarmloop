import type { SandboxMount } from '../../core/files/sandbox-mount';
import { repositoryScreens } from '../../environment/screens/repository-screens';

/** The names of the pages of every mounted repository's committed screens, once each; none for a project without screens. */
export async function pageNamesOf(mounts: SandboxMount[]): Promise<string[]> {
  const found = await Promise.all(mounts.map(async (mount) => (await repositoryScreens(mount.hostPath))?.pages ?? []));
  return [...new Set(found.flat())];
}

/**
 * What is wrong with the pages an answer asks to check, for the agent to fix: a name the project's screens lack is
 * a question for a person, never a guess. A subtask (its parent's pages given, `[]` when the parent stored none) may
 * not go beyond the pages the run that started it checks.
 */
export function checkPageErrors(
  answered: string[] | undefined,
  known: string[],
  parentPages: string[] | null,
): string[] {
  return (answered ?? []).flatMap((name) => {
    if (!known.includes(name)) {
      return [
        `${name} is not a page in screens.pages (pages: ${known.join(', ')}). Do not guess: ask a person in questions which page is meant.`,
      ];
    }
    if (parentPages && !parentPages.includes(name)) {
      return [
        `${name} is not a page the run that started this task checks (${parentPages.join(', ')}); a page beyond them is a question for it.`,
      ];
    }
    return [];
  });
}
