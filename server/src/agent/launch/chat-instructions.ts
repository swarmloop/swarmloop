import { createHash } from 'crypto';
import { existsSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';

const DIGEST_FILE = 'instructions-digest';

function digestOf(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

/** Notes the instructions a new chat is opened with, in the chat's state folder, so a later launch can compare. */
export function recordChatInstructions(statePath: string, instructions: string): void {
  writeFileSync(join(statePath, DIGEST_FILE), digestOf(instructions));
}

/** True when the chat in `statePath` was opened with these instructions. A chat with no note holds none of them. */
export function chatHoldsInstructions(statePath: string, instructions: string): boolean {
  const file = join(statePath, DIGEST_FILE);
  return existsSync(file) && readFileSync(file, 'utf8') === digestOf(instructions);
}
