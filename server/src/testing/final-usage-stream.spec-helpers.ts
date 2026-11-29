import { readFileSync } from 'fs';
import { join } from 'path';

/**
 * A Claude launch recorded for its final usage: the `assistant` lines of one opus message repeat with a low output, a
 * helper on haiku answers in between, and the `result` line reports each model's final usage and cost.
 */
export const FINAL_USAGE_LINES = readFileSync(
  join(__dirname, '../integrations/agent-runtime/claude/final-usage.recorded.jsonl'),
  'utf8',
)
  .trim()
  .split('\n');

/** The `result` line of the recorded launch. */
export const FINAL_USAGE_RESULT = FINAL_USAGE_LINES.find((line) => line.includes('"type":"result"')) ?? '';

/** The launch's own model. */
export const FINAL_USAGE_MODEL = 'claude-opus-5-5';

/** The price table of the recorded launch's models: its tokens at these rates cost what the result line says. */
export const FINAL_USAGE_PRICES = {
  'claude-opus-5-5': {
    inputPerMillion: 4,
    outputPerMillion: 20,
    cacheReadPerMillion: 0.2,
    cacheWritePerMillion: 5,
    cacheWrite5mPerMillion: 5,
    cacheWrite1hPerMillion: 8,
  },
  'claude-haiku-5-5': {
    inputPerMillion: 1,
    outputPerMillion: 5,
    cacheReadPerMillion: 0.1,
    cacheWritePerMillion: 1.25,
    cacheWrite5mPerMillion: 1.25,
    cacheWrite1hPerMillion: 2,
  },
};
