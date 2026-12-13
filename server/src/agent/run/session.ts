import { existsSync } from 'fs';
import { readFile } from 'fs/promises';
import { recordStepEvent } from '../../core/output/step-event-scope';
import { sessionHome } from '../../history/accounts/session-group';
import type { AgentStepRepository, StoredSession } from '../../history/visits/agent-step.repository';
import { agentStateDir } from '../../sandbox/launch/launch';
import { retryCrash } from '../limits/limits';
import type { KillReason, SessionState } from '../limits/limits';
import type { SessionSlot } from './input';
import type { AgentRunResult } from './result';

/**
 * A message the runner sends into the same chat, closed by the line that says how the answer ends. The line comes from
 * the result module through the launch; a launch that asks for no result block has none.
 */
function withEnding(message: string, ending: string | undefined): string {
  return ending ? `${message} ${ending}` : message;
}

/** Used when a pipeline step does not pass its own continue prompt. */
export const AGENT_CONTINUE =
  'You were stopped by the time limit before you finished. Continue this same task from where you stopped. Do not start over and do not redo edits already made.';

/** The message that goes into the same chat when the agent repeats a failing command. */
export function loopHint(command: string, errorLine: string, ending?: string): string {
  return withEnding(
    `You ran the same command again and again and it failed the same way: \`${command}\`${errorLine ? ` (${errorLine})` : ''}. Try a different approach or explain why it cannot pass. Do not start over and do not redo edits already made.`,
    ending,
  );
}

/** Sent when the agent's background work was killed with its answer, or a resumed chat only reported orphaned tasks. */
export const AGENT_BACKGROUND_KILLED_CONTINUE =
  'Your background work was killed when your last answer ended the process. Run the commands in the foreground and wait for them.';

export function backgroundKilledContinue(ending: string | undefined): string {
  return withEnding(AGENT_BACKGROUND_KILLED_CONTINUE, ending);
}

/** The session of a stored row, in the shape the runner works with. */
function stateOf(stored: StoredSession): SessionState {
  return {
    // A launch that ended before the agent named its chat saves an empty id: no chat to resume.
    chatId: stored.chatId === '' ? null : stored.chatId,
    resumed: stored.resumed,
    completed: stored.completed,
    killReason: stored.killReason as KillReason | null,
    runtime: stored.runtime,
    model: stored.model,
    ...(stored.usd === null ? {} : { usd: stored.usd }),
    ...(stored.resultName === null ? {} : { resultName: stored.resultName }),
  };
}

/** The session a chat keeps in its step's row, when the runtime that opened it is the one asked for. */
async function readSession(
  steps: AgentStepRepository,
  chatKey: string,
  home: string,
  runtime: string,
): Promise<SessionState | null> {
  const stored = await steps.session(chatKey, home);
  return stored?.runtime === runtime ? stateOf(stored) : null;
}

/** The slot of a launch: the chat of `chatKey` in session home `home`, and the launch count of the run `runKey`. */
export function sessionSlot(
  steps: AgentStepRepository,
  place: { runKey: string; chatKey: string; home: string; runtime: string },
): SessionSlot {
  const { runKey, chatKey, home, runtime } = place;
  return {
    read: () => readSession(steps, chatKey, home, runtime),
    save: (state) =>
      steps.saveSession(chatKey, home, {
        chatId: state.chatId ?? '',
        runtime,
        model: state.model ?? '',
        resumed: state.resumed,
        completed: state.completed,
        killReason: state.killReason,
        usd: state.usd ?? null,
        resultName: state.resultName ?? null,
      }),
    drop: () => steps.dropSession(chatKey, home),
    countLaunch: (step) => steps.countLaunch(runKey, step),
  };
}

/** True when a chat id is stored but the CLI state that holds the chat is gone, as after retention of a done run. */
export function chatStateRemoved(root: string, key: string, step: string, session: SessionState | null): boolean {
  return Boolean(session?.chatId) && !existsSync(agentStateDir(root, key, sessionHome(step)));
}

/** The stored session of a step, or null when its chat cannot be resumed: then the step starts a fresh chat. */
export async function resumableChat(
  steps: AgentStepRepository,
  root: string,
  key: string,
  step: string,
  runtime: string,
): Promise<SessionState | null> {
  const session = await readSession(steps, key, sessionHome(step), runtime);
  return chatStateRemoved(root, key, step, session) ? null : session;
}

const MISSING_CHAT =
  /(?:chat|session|conversation)\b[^\n]{0,80}\b(?:not found|does not exist|doesn't exist|no such|could not be found)|no (?:chat|session|conversation) found/i;

/** True when the CLI answered that the chat it was asked to resume does not exist. */
export function chatMissingAnswer(attempt: AgentRunResult): boolean {
  return attempt.resumed && attempt.exitCode !== 0 && MISSING_CHAT.test(attempt.output ?? '');
}

/**
 * The CLI answered that the stored chat does not exist: its stored session goes. Returns the prompt of the fresh chat
 * to start, or null when the step gave no full prompt or the fresh chat was started already.
 */
export async function dropMissingChat(
  input: { sessionFile: SessionSlot; model: string; runtime: string },
  freshPrompt: string | undefined,
): Promise<string | null> {
  await input.sessionFile.drop();
  if (freshPrompt === undefined) {
    return null;
  }
  recordStepEvent({
    kind: 'session.changed',
    session: 'new chat',
    runtime: input.runtime,
    model: input.model,
    reason: 'chat state removed',
  });
  return freshPrompt;
}

/** The output of earlier launches in a resumed chat. The log keeps it, so the new attempt is appended to it. */
export async function carriedOutput(input: { resumeChatId: string | null; outputFile: string }): Promise<string> {
  if (!input.resumeChatId) {
    return '';
  }
  return readFile(input.outputFile, 'utf8').catch(() => '');
}

/** How many launches the run has used so far, and whether it was halted. */
interface LaunchBudget {
  halted: boolean;
  attempts: number;
  maxLaunches: number;
}

/** The next launch of the same run. A null prompt keeps the current one. */
interface Relaunch {
  chatId: string | null;
  resumed: boolean;
  prompt: string | null;
}

/** Another launch after time or idle, in the same loop as a crash retry. usd and tokens stay down. */
function continueAfterLimit(input: {
  killReason: KillReason | null;
  chatId: string | null;
  continuePrompt: string | null | undefined;
  budget: LaunchBudget;
}): boolean {
  if (input.continuePrompt === null || (input.killReason !== 'time' && input.killReason !== 'idle')) {
    return false;
  }
  return Boolean(input.chatId) && withinBudget(input.budget);
}

function withinBudget(budget: LaunchBudget): boolean {
  return !budget.halted && budget.attempts < budget.maxLaunches;
}

/** A resumed chat that only reported orphaned tasks gets the follow-up once, without counting as an attempt. */
export function resendAfterOrphans(input: {
  attempt: AgentRunResult;
  resumed: boolean;
  resent: boolean;
  budget: LaunchBudget;
}): boolean {
  return input.resumed && input.attempt.orphanOnly === true && !input.resent && withinBudget(input.budget);
}

/** Decides whether the run launches again: a crash retry first, then a continue after a time or idle kill. */
export function relaunchPlan(input: {
  attempt: AgentRunResult;
  chatId: string | null;
  continuePrompt: string | null | undefined;
  /** The hint for the same chat after a loop kill, or null when the loop ends the step. */
  loopPrompt?: string | null;
  /** The one relaunch after an early end was already used. */
  endedEarlyUsed: boolean;
  budget: LaunchBudget;
  /** The line that closes the messages the runner sends itself; see `withEnding`. */
  ending?: string;
}): Relaunch | null {
  const { attempt, budget } = input;
  if (chatMissingAnswer(attempt)) {
    return null;
  }
  if (
    retryCrash({
      exitCode: attempt.exitCode,
      killReason: attempt.killReason,
      decided: attempt.decided === true,
      ...budget,
    })
  ) {
    const chatId = attempt.chatId ?? input.chatId;
    return { chatId, resumed: chatId !== null, prompt: null };
  }
  if (attempt.chatId && attempt.killReason === 'loop' && input.loopPrompt && withinBudget(budget)) {
    return { chatId: attempt.chatId, resumed: true, prompt: input.loopPrompt };
  }
  if (
    attempt.chatId &&
    continueAfterLimit({
      killReason: attempt.killReason,
      chatId: attempt.chatId,
      continuePrompt: input.continuePrompt,
      budget,
    })
  ) {
    return {
      chatId: attempt.chatId,
      resumed: true,
      prompt:
        typeof input.continuePrompt === 'string' ? input.continuePrompt : withEnding(AGENT_CONTINUE, input.ending),
    };
  }
  if (
    attempt.chatId &&
    attempt.killReason === null &&
    attempt.backgroundKilled === true &&
    !input.endedEarlyUsed &&
    withinBudget(budget)
  ) {
    return { chatId: attempt.chatId, resumed: true, prompt: backgroundKilledContinue(input.ending) };
  }
  return null;
}

export function foldAttempt(first: AgentRunResult | null, second: AgentRunResult): AgentRunResult {
  if (!first) {
    return second;
  }
  return {
    ...second,
    tokensIn: first.tokensIn + second.tokensIn,
    tokensOut: first.tokensOut + second.tokensOut,
    usd: first.usd + second.usd,
    calls: first.calls + second.calls,
    samples: [...first.samples, ...second.samples],
    resumed: first.resumed || second.resumed,
    responseText: second.responseText || first.responseText,
    output: `${first.output ?? ''}${second.output ?? ''}`,
    chatId: second.chatId ?? first.chatId,
    durationMs: first.durationMs + second.durationMs,
    startedAt: first.startedAt,
  };
}
