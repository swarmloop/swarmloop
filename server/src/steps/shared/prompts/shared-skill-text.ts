import { readFileSync } from 'fs';
import { join } from 'path';
import { SwarmloopError } from '../../../core/errors/swarmloop-error';

/** The start of a skill line that stands for a shared skill file: `[shared: <path under skills/>]`. */
export const SHARED_SKILL_MARK = '[shared: ';

/** The one copy of a text that several skills share, read from the file `skills/<path>`. */
export function sharedSkillText(path: string): string {
  try {
    return readFileSync(join(__dirname, '../../../../../skills', path), 'utf8').trimEnd();
  } catch {
    throw new SwarmloopError(`shared skill file ${path} is missing`);
  }
}
