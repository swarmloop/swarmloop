import { readCodexStreamLine } from './stream-line';

function read(record: Record<string, unknown>): ReturnType<typeof readCodexStreamLine> {
  return readCodexStreamLine(JSON.stringify(record));
}

describe('readCodexStreamLine', () => {
  it('is null for a line that is no JSON object', () => {
    expect(readCodexStreamLine('not json')).toBeNull();
  });

  it('reads the thread id as the chat', () => {
    expect(read({ type: 'thread.started', thread_id: 'th-1' })?.chatId).toBe('th-1');
  });

  it('reads an agent message as text that replaces the earlier one, and not as the finished message', () => {
    const message = read({ type: 'item.completed', item: { type: 'agent_message', text: 'done' } });
    expect(message?.text).toBe('done');
    expect(message?.finalMessage).toBe(false);
    expect(message?.replaceText).toBe(true);
    expect(read({ type: 'item.completed', item: { type: 'reasoning', text: 'thinking' } })?.finalMessage).toBe(false);
  });

  it('reads a turn as its own usage with cached input apart from the input', () => {
    expect(
      read({ type: 'turn.completed', usage: { input_tokens: 100, cached_input_tokens: 40, output_tokens: 10 } }),
    ).toMatchObject({
      result: true,
      stops: false,
      addUsage: true,
      tokensIn: 60,
      tokensOut: 10,
      cacheRead: 40,
      reportedUsd: null,
    });
  });

  it('reads a turn as one request with no id, model or cache split', () => {
    const piece = read({
      type: 'turn.completed',
      usage: { input_tokens: 1000, cached_input_tokens: 800, output_tokens: 5 },
    });
    expect(piece?.request).toEqual({
      messageId: null,
      model: null,
      parentToolUseId: null,
      input: 200,
      cacheRead: 800,
      cacheWrite: 0,
      cacheWriteSplit: null,
      output: 5,
    });
  });

  it('reads the message of a failed turn and of an error line', () => {
    expect(read({ type: 'turn.failed', error: { message: 'boom' } })?.text).toBe('boom');
    expect(read({ type: 'error', message: 'nope' })?.text).toBe('nope');
  });

  it('reads a result line as the end of the process', () => {
    expect(read({ type: 'result', result: 'ok' })).toMatchObject({ stops: true, addUsage: false });
  });
});
