import { workEvent } from './work-event';

describe('workEvent', () => {
  it('stores a message with its length', () => {
    expect(workEvent({ kind: 'message', text: 'hello' })).toEqual({
      body: { kind: 'agent.message', text: 'hello', chars: 5 },
    });
  });

  it('stores a tool call with its output beside it, not in the event', () => {
    const tool = {
      kind: 'tool',
      tool: 'shell',
      target: 'ls',
      status: 'ok',
      durationMs: 3,
      resultLine: 'exit 0',
      output: 'a\nb',
    } as const;
    const { body, output } = workEvent(tool);
    expect(output).toBe('a\nb');
    expect(body).toEqual({
      kind: 'agent.tool',
      tool: 'shell',
      target: 'ls',
      status: 'ok',
      durationMs: 3,
      resultLine: 'exit 0',
    });
  });

  it('gives no output for a tool call that has none', () => {
    const result = workEvent({
      kind: 'tool',
      tool: 'shell',
      target: 'sleep',
      status: 'unfinished',
      durationMs: 0,
      resultLine: '',
      output: '',
    });
    expect(result).not.toHaveProperty('output');
  });

  it('stores any other block as an agent block', () => {
    expect(workEvent({ kind: 'block', block: 'thinking', type: 'thinking', text: 'hmm' })).toEqual({
      body: { kind: 'agent.block', block: 'thinking', type: 'thinking', text: 'hmm' },
    });
  });
});
