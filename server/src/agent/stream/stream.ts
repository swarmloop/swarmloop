import type { StreamPiece } from '../../integrations/agent-runtime/runtime-stream';
import { sinceRecorded, type ChatUsage } from './since-recorded';

interface CountedUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  reportedUsd: number | null;
}

/** The finished assistant message is the step answer. A later result line does not replace it. */
export function takeAnswer(current: string, locked: boolean, piece: StreamPiece): { text: string; locked: boolean } {
  if (piece.finalMessage && piece.text) {
    return { text: piece.text, locked: true };
  }
  if (locked || !piece.text) {
    return { text: current, locked };
  }
  return { text: piece.replaceText ? piece.text : current + piece.text, locked };
}

export function partOfTotal(total: CountedUsage, prompt: number, recorded: ChatUsage): CountedUsage {
  const promptOwn = sinceRecorded(prompt, recorded.tokensIn);
  const share = prompt > 0 ? promptOwn / prompt : 0;
  const cacheRead = Math.round(total.cacheRead * share);
  const cacheWrite = Math.round(total.cacheWrite * share);
  return {
    input: Math.max(0, promptOwn - cacheRead - cacheWrite),
    output: sinceRecorded(total.output, recorded.tokensOut),
    cacheRead,
    cacheWrite,
    reportedUsd: total.reportedUsd === null ? null : sinceRecorded(total.reportedUsd, recorded.usd),
  };
}
