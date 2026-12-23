import { runtimeFor } from '../../integrations/agent-runtime/agent-runtime.registry';
import { takeAnswer } from './stream';
import { addGuessedLine, emptyUsageGuess } from './guess';

describe('stream usage', () => {
  it('counts a later model round against the context so far', () => {
    const cursor = runtimeFor('cursor');
    const guess = emptyUsageGuess();
    const lines = [
      JSON.stringify({ type: 'user', message: { content: [{ type: 'text', text: 'abcd' }] } }),
      JSON.stringify({ type: 'thinking', subtype: 'delta', text: 'abcd' }),
      JSON.stringify({
        type: 'tool_call',
        subtype: 'started',
        tool_call: { readToolCall: { args: { path: 'abcd' } } },
      }),
      JSON.stringify({
        type: 'tool_call',
        subtype: 'completed',
        tool_call: { readToolCall: { args: { path: 'abcd' }, result: { success: { content: 'abcdefgh' } } } },
      }),
      JSON.stringify({ type: 'thinking', subtype: 'delta', text: 'abcd' }),
      JSON.stringify({
        type: 'result',
        usage: { inputTokens: 10, outputTokens: 2 },
      }),
    ];
    for (const line of lines) {
      const piece = cursor.readStreamLine(line);
      if (piece) {
        addGuessedLine(guess, piece);
      }
    }
    expect(guess.tokensOut).toBe(6);
    expect(guess.tokensIn).toBe(16);
  });

  it('keeps the finished assistant message and ignores the joined result', () => {
    const claude = runtimeFor('claude');
    const lines = [
      JSON.stringify({
        type: 'assistant',
        timestamp_ms: 1,
        message: { content: [{ type: 'text', text: 'The checklist.' }] },
      }),
      JSON.stringify({
        type: 'assistant',
        message: {
          content: [
            {
              type: 'text',
              text: 'implementation:\n- skipped the duplicate\n\nsummary:\n- both screens print every launch\n',
            },
          ],
        },
      }),
      JSON.stringify({
        type: 'result',
        result:
          'The checklist.implementation:\n- skipped the duplicate\n\nsummary:\n- both screens print every launch\n',
      }),
    ];
    let text = '';
    let locked = false;
    for (const line of lines) {
      const piece = claude.readStreamLine(line);
      if (!piece) {
        continue;
      }
      const next = takeAnswer(text, locked, piece);
      text = next.text;
      locked = next.locked;
    }
    const partial = claude.readStreamLine(
      JSON.stringify({ type: 'assistant', timestamp_ms: 2, message: { content: [{ type: 'text', text: ' more' }] } }),
    );
    if (partial) {
      const after = takeAnswer(text, locked, partial);
      text = after.text;
      locked = after.locked;
    }
    expect(text.startsWith('implementation:\n')).toBe(true);
    expect(text.endsWith('launch\n')).toBe(true);
    expect(locked).toBe(true);
  });

  it('answers with the last agent message of a Codex stream, never locked', () => {
    const codex = runtimeFor('codex');
    let answer = '';
    let locked = false;
    for (const body of ['first', 'second']) {
      const piece = codex.readStreamLine(
        JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: body } }),
      );
      if (!piece) {
        continue;
      }
      const next = takeAnswer(answer, locked, piece);
      answer = next.text;
      locked = next.locked;
    }
    expect(answer).toBe('second');
    expect(locked).toBe(false);
  });
});
