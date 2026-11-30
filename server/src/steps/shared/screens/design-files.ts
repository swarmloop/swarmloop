import type { EnvironmentConfig } from '../../../environment/image/manifest-types';
import { DEFAULT_DESIGN } from '../../../environment/project/screens-schema';

/** Where a project keeps its design rules and mockups, with the defaults filled in. */
export function designFiles(environment: EnvironmentConfig): {
  rules: string;
  mockups: string;
  mockupPath: (screen: string) => string;
} {
  const design = environment.design ?? DEFAULT_DESIGN;
  const mockups = design.mockups.replace(/\/+$/, '');
  return { rules: design.rules, mockups, mockupPath: (screen) => `${mockups}/${screen}.html` };
}
