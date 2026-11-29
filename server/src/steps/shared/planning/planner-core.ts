import { readFileSync } from 'fs';
import { join } from 'path';
import { SwarmloopError } from '../../../core/errors/swarmloop-error';

/** The skill line that stands for the core text of the planners. */
export const PLANNER_CORE_MARK = '[planner core]';

/** The start of a skill line that stands for one section of the core text: `[planner core: <heading>]`. */
export const PLANNER_CORE_SECTION_MARK = '[planner core: ';

/** The one copy of the rules the three planners share, read from `skills/plan/planner-core.md`. */
export function plannerCore(): string {
  return readFileSync(join(__dirname, '../../../../../skills', 'plan', 'planner-core.md'), 'utf8').trimEnd();
}

/** The text under one `##` heading of the core, up to the next `##` heading. */
export function plannerCoreSection(heading: string): string {
  const lines = plannerCore().split('\n');
  const start = lines.indexOf(`## ${heading}`);
  if (start < 0) {
    throw new SwarmloopError(`planner core has no section "${heading}"`);
  }
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => line.startsWith('## '));
  return (end < 0 ? rest : rest.slice(0, end)).join('\n').trim();
}
