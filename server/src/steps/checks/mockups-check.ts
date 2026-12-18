import { basename } from 'path';
import type { PlanMockup } from '../../agent-result/definitions/plan/plan';
import type { SandboxMount } from '../../core/files/sandbox-mount';
import { RequiredCheckFailed } from '../../environment/project/environments';
import { repositoryScreens } from '../../environment/screens/repository-screens';
import { foreignPaths, ownWrites } from '../shared/git-work/own-writes';
import { gitOrNull, meetingWithBase, splitLines } from '../shared/screens/base-git';
import { designFiles } from '../shared/screens/design-files';

/** The name a changed mockup goes by in the failed checks. */
const MOCKUPS_CHECK = 'mockups';

/** The files of the folder that the branch changes against where it meets its base, the worktree and new files included. */
async function changedMockups(tree: string, mergeBase: string, folder: string): Promise<string[]> {
  const changed = splitLines(await gitOrNull(tree, ['diff', '--name-only', mergeBase, '--', folder]));
  const added = splitLines(await gitOrNull(tree, ['ls-files', '--others', '--exclude-standard', '--', folder]));
  return [...new Set([...changed, ...added])];
}

/**
 * An approved mockup is final: only a plan writes the mockups folder. For each repository whose manifest names screens,
 * a change of the run's branch to a file of that folder that the plans of the run did not write, with the HTML they
 * stored, is a failed check named `mockups`. The removal of a mockup that a plan names as removed is the run's own
 * write, and so is the removal of the committed HTML of a page with an approved picture, which has no mockup of its own. It names each file and goes back to implement, so the file is put back.
 * A tree without screens, without a base or without a common commit with it checks nothing.
 */
export async function checkMockupsFolder(
  mounts: SandboxMount[],
  prompt: string | null,
  mockups: PlanMockup[],
  pictured: readonly string[] = [],
): Promise<void> {
  const failures: { repo: string; paths: string[] }[] = [];
  for (const mount of mounts) {
    const environment = (await repositoryScreens(mount.hostPath))?.environment;
    const meeting = environment ? await meetingWithBase(mount.hostPath, prompt) : null;
    if (!environment || !meeting) {
      continue;
    }
    const folder = designFiles(environment).mockups;
    const paths = await changedMockups(mount.hostPath, meeting.mergeBase, folder);
    const foreign = await foreignPaths(mount.hostPath, paths, ownWrites(environment, mockups, pictured));
    if (foreign.length > 0) {
      failures.push({ repo: basename(mount.hostPath), paths: foreign });
    }
  }
  if (failures.length > 0) {
    throw new RequiredCheckFailed(
      failures
        .map(
          ({ repo, paths }) =>
            `${repo}: the mockups folder was changed by hand (${MOCKUPS_CHECK}): ${paths.join(', ')}\n` +
            'An approved mockup is final and only a plan writes the mockups folder. Put each file back as it is on the base. ' +
            'A plan removes a mockup by naming it in `mockups` with `change: removed` and no `html`.',
        )
        .join('\n\n'),
      failures.map(({ repo, paths }) => ({ repo, command: MOCKUPS_CHECK, tail: paths.join('\n') })),
    );
  }
}
