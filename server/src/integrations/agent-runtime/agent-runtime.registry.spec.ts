import { claudeEvent } from './json-stream-events';
import { codexEvent } from './codex/log-events';
import {
  logEventOfAnyRuntime,
  paidUseUnseenConnections,
  runtimeFor,
  runtimeForCommand,
  withoutRuntimeSignatures,
} from './agent-runtime.registry';

describe('agent runtime registry', () => {
  it('resolves codex by name and by command', () => {
    expect(runtimeFor('codex').name).toBe('codex');
    expect(runtimeFor('codex').component).toBe('agent-codex');
    expect(runtimeForCommand('codex').command).toBe('codex');
  });

  it('drops a Claude signature line from a text, keeps the other lines, and leaves a text without one as it is', () => {
    const signed = '- [x] tested\n🤖 Generated with [Claude Code](https://claude.com/claude-code)\n- [ ] documented';
    expect(withoutRuntimeSignatures(signed)).toBe('- [x] tested\n- [ ] documented');
    const plain = '- [x] tested\n\n- [ ] documented\n';
    expect(withoutRuntimeSignatures(plain)).toBe(plain);
  });

  it('leaves the text as it is in codex and cursor, which have no signature line to remove', () => {
    const text = 'Generated with Claude Code\n- [x] tested';
    expect(runtimeFor('codex').withoutSignature(text)).toBe(text);
    expect(runtimeFor('cursor').withoutSignature(text)).toBe(text);
  });

  it('declares a 60-minute cache and a context page for claude, and neither for codex and cursor', () => {
    expect(runtimeFor('claude').cacheMinutes).toBe(60);
    expect(runtimeFor('claude').contextSource).toBe('https://platform.claude.com/docs/en/models/overview.md');
    for (const name of ['codex', 'cursor'] as const) {
      expect(runtimeFor(name).cacheMinutes).toBeNull();
      expect(runtimeFor(name).contextSource).toBeNull();
    }
  });

  it('lists the connections of the runtimes whose paid use it cannot see', () => {
    expect(paidUseUnseenConnections().map((connection) => connection.id)).toEqual(['cursor', 'codex']);
  });

  describe('log events', () => {
    const claudeMessage = { type: 'assistant', message: { content: [{ type: 'text', text: 'Hi' }] } };
    const cursorTool = {
      type: 'tool_call',
      subtype: 'started',
      tool_call: { shellToolCall: { args: { command: 'ls' } } },
    };
    const codexMessage = { type: 'item.completed', item: { type: 'agent_message', text: 'Hi' } };
    const codexFailure = { type: 'turn.failed', message: 'quota used' };

    it('reads a record of any runtime as the Claude reader or else the Codex reader did', () => {
      for (const record of [
        claudeMessage,
        cursorTool,
        codexMessage,
        codexFailure,
        { type: 'error' },
        { type: 'other' },
      ]) {
        expect(logEventOfAnyRuntime(record)).toEqual(claudeEvent(record) ?? codexEvent(record));
      }
      expect(logEventOfAnyRuntime(codexMessage)).toEqual({ kind: 'speech', type: 'assistant', text: 'Hi' });
      expect(logEventOfAnyRuntime({ type: 'other' })).toBeNull();
    });

    it('reads only its own records with a runtime reader', () => {
      expect(runtimeFor('codex').logEvent(codexMessage)).toEqual({ kind: 'speech', type: 'assistant', text: 'Hi' });
      expect(runtimeFor('claude').logEvent(codexMessage)).toBeNull();
      expect(runtimeFor('cursor').logEvent(cursorTool)).toEqual(runtimeFor('claude').logEvent(cursorTool));
      expect(runtimeFor('codex').logEvent(cursorTool)).toBeNull();
    });
  });
});
