import type { PlanResult } from '../../../agent-result/definitions/plan/plan';
import type { AppConfig } from '../../../config/env/env';
import type { ScreensConfig } from '../../../environment/image/manifest-types';
import type { DocumentRepository } from '../../../history/documents/document.repository';
import type { RunRepository } from '../../../history/runs/run.repository';
import { screenSchemes } from '../../../environment/project/sections/screens-schema';
import { resolvePicture } from '../../shared/screens/approved-looks';
import { addsScreens } from './page-rule';

/** What the plan's check of its approved looks reads: the config for the files, the runs above, and their plan results. */
export interface LooksDeps {
  config: AppConfig;
  runs: Pick<RunRepository, 'findById'>;
  documents: DocumentRepository;
}

/**
 * The error lines of the approved looks a plan result names: a picture that is no file attached to the task or its epic,
 * a page that is not one of the project's screens (unless the plan's own items add the screens, in its environment
 * file), a width or height given alone, and a scheme that is missing or that the screens do not draw. `repos` are the
 * repository names of the run, which the plan visit already read.
 */
export async function looksErrors(
  result: PlanResult,
  run: { key: string; parentRunId?: number | null },
  deps: LooksDeps,
  screens: ScreensConfig | undefined,
  repos: string[],
): Promise<string[]> {
  const errors: string[] = [];
  const pages = (screens?.pages ?? []).map((page) => page.name);
  const schemes = screenSchemes(screens);
  const looks = result.approvedLooks ?? [];
  const adds = looks.length > 0 && addsScreens(result, repos);
  for (const { page, picture, scheme, width, height } of looks) {
    if (!(await resolvePicture(deps, run, picture))) {
      errors.push(
        `approvedLooks: ${picture} is not a file attached to this task or its epic; name a picture from the Attachments section`,
      );
    }
    if (!pages.includes(page) && !adds) {
      errors.push(`approvedLooks: ${page} is not a page of the project's screens (${pages.join(', ') || 'none'})`);
    }
    if ((width === undefined) !== (height === undefined)) {
      errors.push(`approvedLooks: ${picture} gives a width or a height alone; give both, or neither`);
    }
    if (!scheme) {
      errors.push(`approvedLooks: ${picture} names no scheme; name the scheme it shows, one of: ${schemes.join(', ')}`);
    } else if (!schemes.includes(scheme)) {
      errors.push(`approvedLooks: ${scheme} is not a scheme of the project's screens (${schemes.join(', ')})`);
    }
  }
  return errors;
}
