import { mkdirSync } from 'fs';
import { dirname } from 'path';
import type { SessionSlot } from '../agent/run/input';
import { sessionHome } from '../history/accounts/session-group';
import { agentStateDir } from '../sandbox/launch/launch';

/** What a fake agent launch is given and leaves behind: its chat's state folder and its stored session. */
interface FakeLaunch {
  sessionFile?: SessionSlot;
  outputFile?: string;
  runKey?: string;
  chatKey?: string;
  step: string;
  resultName?: string;
}

/**
 * Like a real run, a fake launch leaves its chat's state folder behind and saves its session through the slot.
 * The data folder is the one the launch's output file is in.
 */
export async function leaveSession(input: FakeLaunch, chatId: string): Promise<void> {
  if (!input.sessionFile || !input.runKey || !input.outputFile) return;
  const root = dirname(dirname(input.outputFile));
  mkdirSync(agentStateDir(root, input.chatKey ?? input.runKey, sessionHome(input.step)), { recursive: true });
  await input.sessionFile.save({
    chatId,
    resultName: input.resultName,
    resumed: true,
    completed: true,
    killReason: null,
  });
}
