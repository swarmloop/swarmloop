import type { PlanResult } from '../../../agent-result/definitions/plan/plan';
import type { AppConfig } from '../../../config/env/env';
import type { ScreensConfig } from '../../../environment/image/manifest-types';
import type { DocumentRepository } from '../../../history/documents/document.repository';
import type { RunRepository } from '../../../history/runs/run.repository';
import { screenSchemes } from '../../../environment/project/screens-schema';
import { approvedLooks, resolvePicture } from '../../shared/screens/approved-looks';

/** What the plan's check of its approved looks reads: the config for the files, the runs above, and their plan results. */
export interface LooksDeps {
  config: AppConfig;
  runs: Pick<RunRepository, 'findById'>;
  documents: DocumentRepository;
}

/**
 * The error lines of the approved looks a plan result names: a picture that is no file attached to the task or its epic,
 * a page that is not one of the project's screens, a scheme that is missing or that the screens do not draw, and a mockup for a page that has an approved picture (this plan's or
 * a run above it), since the picture is that page's mockup.
 */
export async function looksErrors(
  result: PlanResult,
  run: { key: string; parentRunId?: number | null },
  deps: LooksDeps,
  screens: ScreensConfig | undefined,
): Promise<string[]> {
  const errors: string[] = [];
  const pages = (screens?.pages ?? []).map((page) => page.name);
  const schemes = screenSchemes(screens);
  for (const { page, picture, scheme } of result.approvedLooks ?? []) {
    if (!(await resolvePicture(deps, run, picture))) {
      errors.push(
        `approvedLooks: ${picture} is not a file attached to this task or its epic; name a picture from the Attachments section`,
      );
    }
    if (!pages.includes(page)) {
      errors.push(`approvedLooks: ${page} is not a page of the project's screens (${pages.join(', ') || 'none'})`);
    }
    if (!scheme) {
      errors.push(`approvedLooks: ${picture} names no scheme; name the scheme it shows, one of: ${schemes.join(', ')}`);
    } else if (!schemes.includes(scheme)) {
      errors.push(`approvedLooks: ${scheme} is not a scheme of the project's screens (${schemes.join(', ')})`);
    }
  }
  const pictured = new Set((await approvedLooks(run, deps, result.approvedLooks ?? [])).map((look) => look.page));
  for (const { screen } of result.mockups ?? []) {
    if (pictured.has(screen)) {
      errors.push(`mockups: ${screen} has an approved picture, which is its mockup; send no mockup for it`);
    }
  }
  return errors;
}
