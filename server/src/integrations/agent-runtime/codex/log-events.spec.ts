import { codexEvent } from './log-events';

describe('codexEvent', () => {
  it('reads a completed agent message as the assistant speaking', () => {
    const record = { type: 'item.completed', item: { type: 'agent_message', text: 'All done' } };
    expect(codexEvent(record)).toEqual({ kind: 'speech', type: 'assistant', text: 'All done' });
  });

  it('reads a started command as an open shell call', () => {
    const record = { type: 'item.started', item: { id: 'c1', type: 'command_execution', command: 'ls' } };
    expect(codexEvent(record)).toEqual({
      kind: 'tool',
      call: { label: 'shell', detail: 'ls', outcome: '', completed: false, id: 'c1', exit: undefined, failed: false },
    });
  });

  it('reads a completed command with its exit code and output', () => {
    const record = {
      type: 'item.completed',
      item: { id: 'c1', type: 'command_execution', command: 'npm test', exit_code: 2, aggregated_output: 'oops\n' },
    };
    expect(codexEvent(record)).toEqual({
      kind: 'tool',
      call: { label: 'shell', detail: 'npm test', outcome: 'oops', completed: true, id: 'c1', exit: 2, failed: true },
    });
  });

  it('reads a file change as an edit that names its paths', () => {
    const record = {
      type: 'item.completed',
      item: { id: 'f1', type: 'file_change', changes: [{ path: 'a.ts' }, { path: 'b.ts' }, {}] },
    };
    expect(codexEvent(record)).toEqual({
      kind: 'tool',
      call: { label: 'edit', detail: 'a.ts, b.ts', outcome: '', completed: true, id: 'f1' },
    });
  });

  it('ignores an item that is neither a message, a command nor a file change', () => {
    expect(codexEvent({ type: 'item.completed', item: { type: 'reasoning', text: 'hmm' } })).toEqual({
      kind: 'ignore',
    });
    expect(codexEvent({ type: 'item.started', item: { type: 'agent_message', text: 'x' } })).toEqual({
      kind: 'ignore',
    });
  });

  it('reads a failed turn as a block with its failure text', () => {
    expect(codexEvent({ type: 'turn.failed', error: { message: 'quota used' } })).toEqual({
      kind: 'block',
      type: 'turn.failed',
      text: 'quota used',
    });
  });

  it('gives null for a record of another kind', () => {
    expect(codexEvent({ type: 'assistant' })).toBeNull();
    expect(codexEvent({})).toBeNull();
  });
});
