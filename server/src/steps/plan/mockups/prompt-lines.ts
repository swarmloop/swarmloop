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
