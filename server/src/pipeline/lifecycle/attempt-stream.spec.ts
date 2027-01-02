import type { AgentCallRow } from '../../history/agent-calls/agent-call';
import type { RunEntity } from '../../history/entities';
import { AttemptStream } from './attempt-stream';

const row = (fields: Partial<AgentCallRow>): AgentCallRow =>
  ({
    id: 1,
    stepStatId: 0,
    inputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 0,
    ownUsd: 0,
    ...fields,
  }) as AgentCallRow;

/** The rows of an attempt that no stored visit holds, as the log gives them. */
function streamOf(rows: AgentCallRow[]): AttemptStream {
  return new AttemptStream({ rowsOfAttempt: async () => rows } as never);
}

describe('AttemptStream', () => {
  const run = { currentStep: 'code-review', activeAttempt: 'a1' } as RunEntity;

  it('gives the tokens, cost and row ids of the attempt from the log, with no output read', async () => {
    const found = await streamOf([
      row({ id: 4, inputTokens: 10, cacheReadTokens: 20, cacheWriteTokens: 5, outputTokens: 3, ownUsd: 0.5 }),
      row({ id: 5, outputTokens: 2, ownUsd: 0.25 }),
    ]).read(run);
    expect(found).toEqual({ tokensIn: 35, tokensOut: 5, usd: 0.75, callIds: [4, 5], ran: null });
  });

  it('counts the rows of every step of the attempt, the report and its helpers included', async () => {
    const found = await streamOf([
      row({ id: 1, step: 'code-review-code', ownUsd: 2 }),
      row({ id: 2, step: 'code-review-report', ownUsd: 1 }),
      row({ id: 3, step: 'code-review', ownUsd: 0.5 }),
    ]).read(run);
    expect(found).toMatchObject({ usd: 3.5, callIds: [1, 2, 3] });
  });

  it('holds nothing for a run without an attempt', async () => {
    const found = await streamOf([row({ ownUsd: 9 })]).read({ ...run, activeAttempt: null });
    expect(found).toEqual({ tokensIn: 0, tokensOut: 0, usd: 0, callIds: [], ran: null });
  });

  it("names the runtime and model of the launch's newest call, not a helper's or a refused start's", async () => {
    const call = { kind: 'call', endKind: 'done', runtime: 'claude' };
    const found = await streamOf([
      row({ id: 1, ...call, step: 'code-review-code', model: 'first' }),
      row({ id: 2, ...call, step: 'code-review-report', runtime: 'codex', model: 'last' }),
      row({ id: 3, kind: 'helper', step: 'code-review-report', runtime: 'claude', model: 'helper' }),
      row({ id: 4, ...call, step: 'code-review-report', endKind: 'refused', model: 'refused' }),
      row({ id: 5, ...call, step: 'implement', model: 'other step' }),
    ]).read(run);
    expect(found.ran).toEqual({ runtime: 'codex', model: 'last' });
  });
});
