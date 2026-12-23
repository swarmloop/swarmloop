import { claudeEvent } from './json-stream-events';

describe('claudeEvent', () => {
  it('reads an assistant message without tool calls as the assistant speaking', () => {
    const record = { type: 'assistant', message: { content: [{ type: 'text', text: 'Hello' }] } };
    expect(claudeEvent(record)).toEqual({ kind: 'speech', type: 'assistant', text: 'Hello' });
  });

  it('reads an assistant message with tool calls as its text, then each call', () => {
    const record = {
      type: 'assistant',
      message: {
        content: [
          { type: 'text', text: 'Looking' },
          { type: 'tool_use', id: 'call-1', name: 'Bash', input: { command: 'ls -la' } },
          { type: 'tool_use', id: 'call-2', name: 'Read', input: { file_path: 'src/a.ts' } },
        ],
      },
    };
    expect(claudeEvent(record)).toEqual({
      kind: 'many',
      events: [
        { kind: 'speech', type: 'assistant', text: 'Looking' },
        {
          kind: 'tool',
          call: { label: 'shell', detail: 'ls -la', outcome: '', completed: false, id: 'call-1' },
        },
        {
          kind: 'tool',
          call: { label: 'read', detail: 'src/a.ts', outcome: '', completed: false, id: 'call-2' },
        },
      ],
    });
  });

  it('reads a failed tool result with the exit code its text names, tied to its call', () => {
    const record = {
      type: 'user',
      message: {
        content: [{ type: 'tool_result', tool_use_id: 'call-1', is_error: true, content: 'Exit code 2\nboom\n' }],
      },
    };
    expect(claudeEvent(record)).toEqual({
      kind: 'many',
      events: [
        {
          kind: 'tool',
          call: {
            label: '',
            detail: '',
            outcome: 'Exit code 2\nboom',
            completed: true,
            id: 'call-1',
            exit: 2,
            failed: true,
          },
        },
      ],
    });
  });

  it('reads a tool result with no error as exit 0, and a user message without results as nothing', () => {
    const record = { type: 'user', message: { content: [{ type: 'tool_result', content: 'fine' }] } };
    expect(claudeEvent(record)).toEqual({
      kind: 'many',
      events: [
        { kind: 'tool', call: { label: '', detail: '', outcome: 'fine', completed: true, exit: 0, failed: false } },
      ],
    });
    expect(claudeEvent({ type: 'user', message: { content: 'plain text' } })).toBeNull();
  });

  it('reads a thinking delta as thinking and a completed thinking as the end of the speech', () => {
    expect(claudeEvent({ type: 'thinking', subtype: 'delta', text: 'hmm' })).toEqual({
      kind: 'speech',
      type: 'thinking',
      text: 'hmm',
    });
    expect(claudeEvent({ type: 'thinking', subtype: 'completed' })).toEqual({ kind: 'close-speech' });
  });

  it('reads the result record as its result text', () => {
    expect(claudeEvent({ type: 'result', result: 'Done' })).toEqual({ kind: 'result', text: 'Done' });
  });

  it('reads a started tool call with its command and a completed one with its exit code and output', () => {
    const args = { command: 'npm test' };
    expect(claudeEvent({ type: 'tool_call', subtype: 'started', tool_call: { shellToolCall: { args } } })).toEqual({
      kind: 'tool',
      call: { label: 'shell', detail: 'npm test', outcome: '', completed: false, failed: false },
    });
    const completed = {
      type: 'tool_call',
      subtype: 'completed',
      tool_call: { shellToolCall: { args, result: { success: { exitCode: 1, stdout: 'failing\n' } } } },
    };
    expect(claudeEvent(completed)).toEqual({
      kind: 'tool',
      call: { label: 'shell', detail: 'npm test', outcome: 'failing', completed: true, exit: 1, failed: true },
    });
  });

  it('reads a tool call it cannot place as a tool with no call', () => {
    expect(claudeEvent({ type: 'tool_call', subtype: 'started', tool_call: { other: 'x' } })).toEqual({
      kind: 'tool',
      call: null,
    });
  });

  it('reads a connection and a retry record as a block with its subtype and attempt', () => {
    expect(claudeEvent({ type: 'retry', subtype: 'rate_limit', attempt: 2 })).toEqual({
      kind: 'block',
      type: 'retry',
      text: 'rate_limit, attempt 2',
    });
    expect(claudeEvent({ type: 'connection', subtype: 'lost' })).toEqual({
      kind: 'block',
      type: 'connection',
      text: 'lost',
    });
  });

  it('gives null for a record of another kind', () => {
    expect(claudeEvent({ type: 'item.completed' })).toBeNull();
    expect(claudeEvent({})).toBeNull();
  });
});
