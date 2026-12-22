import type { Logger } from '@nestjs/common';
import type { PricedRequest } from '../../../agent/stream/request-usage';
import { NO_USAGE } from '../../../agent/stream/since-recorded';
import { backgroundWork, type WorkOwner } from '../../../core/runtime/background-work';
import type { AgentCallRepository } from '../../../history/agent-calls/agent-call.repository';
import { OpenCall } from './open-call';

function request(messageId: string, usd: number): PricedRequest {
  return {
    messageId,
    model: 'm',
    parentToolUseId: null,
    input: 1,
    cacheRead: 0,
    cacheWrite: 0,
    output: 1,
    usd,
    price: null,
  };
}

/** A repository that keeps the usd of each request it persists; with `failFirst`, its first write throws. */
function recordingCalls(stored: number[], failFirst: boolean): AgentCallRepository {
  let fail = failFirst;
  return {
    addRequest: async (_id: number, usage: { usd: number }) => {
      if (fail) {
        fail = false;
        throw new Error('disk');
      }
      stored.push(usage.usd);
    },
  } as unknown as AgentCallRepository;
}

/** The call's own draft and clock are used only when it finishes, so a request's write needs neither. */
function openCall(calls: AgentCallRepository, logger: Logger, work: WorkOwner): OpenCall {
  const before = { spentUsd: 0, chatSpentUsd: 0, prior: NO_USAGE };
  return new OpenCall(1, before, undefined as never, calls, undefined as never, logger, work);
}

describe('OpenCall', () => {
  it('counts a request in its owner from the moment it is taken, and the owner waits until it is persisted', async () => {
    const stored: number[] = [];
    const work = backgroundWork.owner('OpenCall');
    const call = openCall(recordingCalls(stored, false), undefined as never, work);
    call.onRequest(request('m1', 2));
    expect(backgroundWork.left()).toContain('OpenCall');
    await backgroundWork.settled();
    expect(stored).toEqual([2]);
    expect(backgroundWork.left()).not.toContain('OpenCall');
  });

  it('logs a failed write and persists the next request', async () => {
    const stored: number[] = [];
    const logged: unknown[] = [];
    const logger = { error: (error: unknown) => logged.push(error) } as unknown as Logger;
    const work = backgroundWork.owner('OpenCall');
    const call = openCall(recordingCalls(stored, true), logger, work);
    call.onRequest(request('m1', 1));
    call.onRequest(request('m2', 2));
    await backgroundWork.settled();
    expect(logged).toHaveLength(1);
    expect(stored).toEqual([2]);
  });
});
