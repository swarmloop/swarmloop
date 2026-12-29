import { readFileSync } from 'fs';
import { join } from 'path';

/** The sentences of the shared one-path text, each line one sentence: a prompt that holds the text holds each of them once. */
export const ONE_PATH_LINES = readFileSync(join(__dirname, '../../../../../skills/plan/one-path.md'), 'utf8')
  .split('\n')
  .filter((line) => line.trim() !== '' && !line.startsWith('#'));
