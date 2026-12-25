import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { dirname } from 'path';
import { prettierJson } from './golden-json.spec-helpers';

/**
 * Compares JSON text with a recorded file. `UPDATE_GOLDEN=1` writes the file instead, except when `CI` is set.
 * The file is written in the layout Prettier gives it, so a prettier pass over it changes nothing; the comparison ignores layout.
 */
export function expectJsonFile(file: string, actual: string): void {
  if (process.env.UPDATE_GOLDEN === '1' && !process.env.CI) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, prettierJson(JSON.parse(actual)));
    return;
  }
  if (!existsSync(file)) {
    throw new Error(`golden file ${file} is missing; run the spec with UPDATE_GOLDEN=1 outside CI`);
  }
  expect(JSON.parse(actual)).toEqual(JSON.parse(readFileSync(file, 'utf8')));
}
