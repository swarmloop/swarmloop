import type { StreamPiece } from '../../integrations/agent-runtime/runtime-stream';

/** What one stream line adds to a usage guess. A stream piece has these fields. */
type GuessedLine = Pick<StreamPiece, 'guessKind' | 'guessedIn' | 'guessedOut'>;

interface UsageGuess {
  context: number;
  tokensIn: number;
  tokensOut: number;
  replay: boolean;
}

/** A stream that reports usage only on its result line: live spend counts each model round until that line arrives. */
export function emptyUsageGuess(): UsageGuess {
  return { context: 0, tokensIn: 0, tokensOut: 0, replay: false };
}

export function addGuessedLine(state: UsageGuess, piece: GuessedLine): void {
  if (piece.guessKind === 'user') {
    state.context += piece.guessedIn;
    state.tokensIn += piece.guessedIn;
    return;
  }
  if (piece.guessKind === 'tool-result') {
    state.context += piece.guessedIn;
    state.replay = true;
    return;
  }
  if (piece.guessKind === 'output' && piece.guessedOut > 0) {
    if (state.replay) {
      state.tokensIn += state.context;
      state.replay = false;
    }
    state.tokensOut += piece.guessedOut;
    state.context += piece.guessedOut;
  }
}
