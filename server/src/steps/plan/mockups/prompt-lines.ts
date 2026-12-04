import type { EnvironmentConfig } from '../../../environment/image/manifest-types';
import { designFiles } from '../../shared/screens/design-files';

/** The lines that tell the plan agent where a project keeps its design rules and mockups; none for a project without screens. */
export function mockupPromptLines(environment: EnvironmentConfig | undefined): string[] {
  if (!environment?.screens) return [];
  const design = designFiles(environment);
  return [
    `This project has screens. Its design rules are in ${design.rules}. Its mockups are in ${design.mockups}/, one HTML file named after its screen.`,
  ];
}

/** The line that tells the plan agent which pages the run checks, and that it adds none; none for a project without screens. */
export function checkedPageLines(environment: EnvironmentConfig | undefined, checkPages: string[]): string[] {
  if (!environment?.screens) return [];
  return [
    checkPages.length === 0
      ? 'This run checks no page: nothing is captured.'
      : `This run checks these pages: ${checkPages.join(', ')}. Do not add a page the brief did not ask for; a split task that changes one names it in its description as a page to check.`,
  ];
}
