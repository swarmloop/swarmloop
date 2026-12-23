import { readJsonStreamLine } from './json-stream-line';

function read(record: Record<string, unknown>): ReturnType<typeof readJsonStreamLine> {
  return readJsonStreamLine(JSON.stringify(record));
}

describe('readJsonStreamLine', () => {
  it('is null for a line that is no JSON object', () => {
    expect(readJsonStreamLine('not json')).toBeNull();
    expect(readJsonStreamLine('3')).toBeNull();
    expect(readJsonStreamLine('null')).toBeNull();
  });

  it('guesses what each kind of line adds to the context', () => {
    expect(read({ type: 'user', message: { content: [{ type: 'text', text: 'abcd' }] } })).toMatchObject({
      guessKind: 'user',
      guessedIn: 1,
      guessedOut: 0,
    });
    expect(read({ type: 'thinking', subtype: 'delta', text: 'abcd' })).toMatchObject({
      guessKind: 'output',
      guessedOut: 1,
    });
    expect(
      read({ type: 'tool_call', subtype: 'started', tool_call: { readToolCall: { args: { path: 'abcd' } } } }),
    ).toMatchObject({ guessKind: 'output', guessedIn: 0, guessedOut: 4 });
    expect(
      read({
        type: 'tool_call',
        subtype: 'completed',
        tool_call: { readToolCall: { args: { path: 'abcd' }, result: { success: { content: 'abcdefgh' } } } },
      }),
    ).toMatchObject({ guessKind: 'tool-result', guessedIn: 9, guessedOut: 0 });
    expect(read({ type: 'result', usage: { inputTokens: 10, outputTokens: 2 } })?.guessKind).toBe('none');
  });

  it('tells the finished assistant message from a partial one', () => {
    const final = read({ type: 'assistant', message: { content: [{ type: 'text', text: 'The checklist.' }] } });
    expect(final).toMatchObject({ finalMessage: true, text: 'The checklist.', replaceText: false });
    const partial = read({
      type: 'assistant',
      timestamp_ms: 2,
      message: { content: [{ type: 'text', text: ' more' }] },
    });
    expect(partial).toMatchObject({ finalMessage: false, text: ' more' });
  });

  it('ends the process on a result line that replaces what was streamed', () => {
    expect(read({ type: 'result', result: 'ok' })).toMatchObject({
      result: true,
      stops: true,
      addUsage: false,
      text: 'ok',
      replaceText: true,
    });
  });

  it('reads the usage and the cost a line reports', () => {
    expect(
      read({
        type: 'result',
        total_cost_usd: 0.5,
        usage: { input_tokens: 3, cache_read_input_tokens: 4, cache_creation_input_tokens: 5, output_tokens: 6 },
      }),
    ).toMatchObject({ tokensIn: 3, cacheRead: 4, cacheWrite: 5, tokensOut: 6, reportedUsd: 0.5 });
  });

  it('reads the chat id of a line', () => {
    expect(read({ type: 'system', subtype: 'init', session_id: 'chat-1' })?.chatId).toBe('chat-1');
    expect(read({ type: 'system', subtype: 'init' })?.chatId).toBeNull();
  });

  it('reads the message of an error line', () => {
    expect(read({ type: 'error', message: 'nope' })?.text).toBe('nope');
    expect(read({ type: 'error', error: { message: 'boom' } })?.text).toBe('boom');
  });

  it('reads one request from an assistant message with its id, model and helper link', () => {
    const piece = read({
      type: 'assistant',
      parent_tool_use_id: 'tool-1',
      message: {
        id: 'msg-1',
        model: 'm',
        usage: { input_tokens: 3, cache_read_input_tokens: 4, cache_creation_input_tokens: 5, output_tokens: 6 },
      },
    });
    expect(piece?.request).toEqual({
      messageId: 'msg-1',
      model: 'm',
      parentToolUseId: 'tool-1',
      input: 3,
      cacheRead: 4,
      cacheWrite: 5,
      cacheWriteSplit: null,
      output: 6,
    });
    expect(read({ type: 'result', usage: { input_tokens: 1 } })?.request).toBeNull();
  });

  it('reads the cache writes by cache length', () => {
    const piece = read({
      type: 'assistant',
      message: {
        id: 'msg-1',
        usage: { cache_creation: { ephemeral_5m_input_tokens: 7, ephemeral_1h_input_tokens: 9 } },
      },
    });
    expect(piece?.request?.cacheWriteSplit).toEqual({ fiveMinute: 7, oneHour: 9 });
  });

  describe('a background event', () => {
    it('ends a task a notification says was killed', () => {
      expect(read({ type: 'system', subtype: 'task_notification', status: 'killed' })).toMatchObject({
        backgroundEvent: 'ended',
        taskEnded: true,
      });
    });

    it('ends when every task a change lists is stopped or killed', () => {
      const ended = read({
        type: 'system',
        subtype: 'background_tasks_changed',
        tasks: [{ status: 'stopped' }, { status: 'killed' }],
      });
      expect(ended).toMatchObject({ backgroundEvent: 'ended', taskEnded: false });
    });

    it('is another event for any other status', () => {
      expect(read({ type: 'system', subtype: 'task_notification', status: 'completed' })).toMatchObject({
        backgroundEvent: 'other',
        taskEnded: false,
      });
      expect(
        read({
          type: 'system',
          subtype: 'background_tasks_changed',
          tasks: [{ status: 'running' }, { status: 'killed' }],
        })?.backgroundEvent,
      ).toBe('other');
    });

    it('is no event for a system line of another subtype', () => {
      expect(read({ type: 'system', subtype: 'init' })?.backgroundEvent).toBeNull();
    });
  });
});
