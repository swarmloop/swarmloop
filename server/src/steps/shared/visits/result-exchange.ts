import { readResult } from '../../../agent-result/read-result';
import { refusedResultFollowUp, resultFollowUp } from '../../../agent-result/result-follow-up';
import type { AgentRunResult } from '../../../agent/run/runner';
import { ResultInvalid } from '../questions/answer-errors';
import { combineAgentResults } from '../agent-start/agent-result';
import type { AgentLaunchRequest } from '../agent-start/agent-launch-request';

const MAX_RESULT_FOLLOW_UPS = 2;

interface ResultExchange {
  result: AgentRunResult;
  value: unknown;
}

/** The errors of one answer: the result block against the schema, then the checks the server makes on the value. */
async function errorsOf(
  request: AgentLaunchRequest,
  text: string,
): Promise<{ value?: unknown; errors: string[]; refused: boolean }> {
  if (!request.result) {
    return { errors: [], refused: false };
  }
  const read = readResult(request.result, text);
  if (!read.ok) {
    return { errors: read.errors, refused: false };
  }
  return { value: read.value, errors: (await request.check?.(read.value)) ?? [], refused: true };
}

/** An answer of a clean exit is read; a limit, an outage of the model host, a kill or a bad exit is handled by the caller. */
export function answerIsReadable(request: AgentLaunchRequest, result: AgentRunResult): boolean {
  return (
    Boolean(request.result) && result.exitCode === 0 && !result.limit && !result.outage && !result.backgroundKilled
  );
}

/**
 * Reads the result block of the answer. A block that cannot be read or breaks its schema gets the follow-up that lists
 * its errors; a block the server's check refuses gets the follow-up that says nothing was applied and asks for the
 * whole block. Each error comes with the part of the definition it is about, at most twice in the same chat; after
 * that the step fails with the errors of the last answer.
 */
export async function exchangeResult(
  request: AgentLaunchRequest,
  first: AgentRunResult,
  again: (followUp: string) => Promise<AgentRunResult>,
): Promise<ResultExchange> {
  const results = [first];
  for (let sent = 0; ; sent += 1) {
    const last = results[results.length - 1];
    const { value, errors, refused } = await errorsOf(request, last.responseText);
    if (errors.length === 0) {
      return { result: combineAgentResults(results) ?? last, value };
    }
    if (sent === MAX_RESULT_FOLLOW_UPS) {
      const result = combineAgentResults(results) ?? last;
      throw new ResultInvalid(errors, result.output, result);
    }
    const next = await again(
      refused ? refusedResultFollowUp(errors, request.result) : resultFollowUp(errors, request.result),
    );
    results.push(next);
    if (!answerIsReadable(request, next)) {
      return { result: combineAgentResults(results) ?? next, value: undefined };
    }
  }
}

/** The result, the rows it wrote and the value its block held; the value is absent when the launch ended on a limit or a kill. */
export type LaunchResult = AgentRunResult & {
  resultValue?: unknown;
  /** Set on every result the launcher returns: the ids of every row of the log the launch wrote: its calls, follow-ups, helpers and the rows of a failover chain. */
  callIds?: number[];
};

/** The request of a follow-up: the same chat, the errors, and the full prompt with them when the chat is gone. */
export function resultFollowUpRequest(request: AgentLaunchRequest, followUp: string): AgentLaunchRequest {
  return {
    ...request,
    prompt: followUp,
    freshPrompt: `${request.freshPrompt ?? request.prompt}\n\n${followUp}`,
    continuePrompt: null,
    resume: undefined,
  };
}

/** A launch that follows a failed answer starts by telling the agent every error of it, each with the part of the definition it is about. */
export function withAnswerErrors(request: AgentLaunchRequest): AgentLaunchRequest {
  if (!request.answerErrors?.length) {
    return request;
  }
  const followUp = resultFollowUp(request.answerErrors, request.result);
  const append = (prompt: string): string => `${prompt}\n\n${followUp}`;
  const briefFor = request.briefFor;
  return {
    ...request,
    answerErrors: undefined,
    prompt: append(request.prompt),
    freshPrompt: append(request.freshPrompt ?? request.prompt),
    brief: request.brief === undefined ? undefined : append(request.brief),
    briefFor: briefFor && ((runtime) => append(briefFor(runtime))),
  };
}
