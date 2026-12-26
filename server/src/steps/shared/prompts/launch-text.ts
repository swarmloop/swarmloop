import { withAttachments, type EpicFiles } from './attachments-section';
import { AGENT_FOREGROUND_RULE } from './skill-prompt';
import { withLogReads } from '../requirement-reads/outside-reads';

/** What a launch's request holds of the text an agent is given. */
interface LaunchTexts {
  prompt: string;
  freshPrompt?: string;
}

/** The instructions of every launch: the language line and the foreground rule, then the role's skill and project rules when it has them. */
export function launchInstructions(language: string, instructions?: string): string {
  const head = `${language}\n${AGENT_FOREGROUND_RULE}`;
  return instructions ? `${head}\n\n${instructions}` : head;
}

/** The message of a launch, and the one for a fresh chat when the first is a follow-up: the visit's data and ask, with the files of the run and its epics, and the folder of the files its checks kept when it has any. */
export function launchPrompts(
  request: LaunchTexts,
  names: string[],
  epics: EpicFiles[],
  checkFiles: boolean,
): { prompt: string; freshPrompt?: string } {
  const wrapped = (text: string): string => withLogReads(withAttachments(text, names, epics, checkFiles));
  return {
    prompt: wrapped(request.prompt),
    freshPrompt: request.freshPrompt === undefined ? undefined : wrapped(request.freshPrompt),
  };
}

/** What the call log shows as the request: the instructions the runtime was given, then the message. */
export function requestTextOf(prompt: string, instructions: string | undefined): string {
  return instructions ? `${instructions}\n\n${prompt}` : prompt;
}
