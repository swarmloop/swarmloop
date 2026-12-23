import { logFinished, plainLogMessages } from './readable-log';
import { AgentWorkFeed } from './work-feed';
import { logEventOfAnyRuntime } from '../../integrations/agent-runtime/agent-runtime.registry';
import { agentDecision } from './agent';
import { reviewChipStatus } from './review';

describe('readableLog', () => {
  it('reads a shell log or a note as plain blocks, one per line', () => {
    expect(plainLogMessages('waiting for output\n$ npm ci\n')).toEqual([
      { type: 'status', text: 'waiting for output', code: null },
      { type: 'note', text: '$ npm ci', code: null },
    ]);
  });

  it('treats a result or exit line as finished', () => {
    expect(logFinished(`${JSON.stringify({ type: 'thinking', text: 'look' })}\n`)).toBe(false);
    expect(logFinished(`${JSON.stringify({ type: 'result', usage: {} })}\n`)).toBe(true);
    expect(logFinished('process exited 0\n')).toBe(true);
    expect(logFinished('process killed: idle\n')).toBe(true);
    expect(logFinished('thinking\nprocess killed: time\nthinking\n')).toBe(false);
    expect(logFinished('process killed: time\nprocess started\n')).toBe(false);
    const quoted =
      '{"type":"tool_call","snippet":"reviewChipStatus(\'decision: return\\\\nprocess exited 0\\\\n\')"}\n';
    expect(logFinished(quoted)).toBe(false);
    expect(reviewChipStatus(quoted)).toBe(null);
    const block = (decision: string): string =>
      `notes\n\n\`\`\`json\n${JSON.stringify({ decision, review: 'notes', summary: [] })}\n\`\`\`\n`;
    const answered = (decision: string): string => `${JSON.stringify({ type: 'result', result: block(decision) })}\n`;
    expect(reviewChipStatus(answered('return'))).toBe('returned');
    expect(reviewChipStatus(answered('ok'))).toBe('done');
    expect(reviewChipStatus(answered('maybe'))).toBe('failed');
    // A decision line in prose is not a decision.
    expect(reviewChipStatus(`${JSON.stringify({ type: 'result', result: 'notes\ndecision: return\n' })}\n`)).toBe(
      'failed',
    );
    // The prompt is not an answer, even when it holds an example block.
    const prompt = JSON.stringify({ type: 'user', message: { content: [{ type: 'text', text: block('ok') }] } });
    expect(reviewChipStatus(`${prompt}\nprocess exited 1\n`)).toBe('failed');
    expect(reviewChipStatus(`${prompt}\n${answered('return')}`)).toBe('returned');
  });
});

describe('AgentWorkFeed', () => {
  const started = (command: string) =>
    `${JSON.stringify({ type: 'tool_call', subtype: 'started', tool_call: { shellToolCall: { args: { command } } } })}\n`;
  const completed = `${JSON.stringify({
    type: 'tool_call',
    subtype: 'completed',
    tool_call: { shellToolCall: { result: { success: {} } } },
  })}\n`;

  it('settles the tools of a later launch as they arrive after a tool of an earlier launch was left open', () => {
    const feed = new AgentWorkFeed(['/work'], logEventOfAnyRuntime, () => 0);
    feed.push(started('sleep 100'));
    expect(feed.finish()).toMatchObject([{ kind: 'tool', target: 'sleep 100', status: 'unfinished' }]);
    expect(feed.push(started('npm test'))).toEqual([]);
    expect(feed.push(completed)).toMatchObject([{ kind: 'tool', target: 'npm test', status: 'ok' }]);
  });
});

describe('agentDecision over the texts an agent said', () => {
  it.each([
    ['one line', '```json\n{"decision":"ok","notes":"fine"}\n```'],
    ['many lines', '```json\n{\n  "decision": "ok",\n  "notes": "fine"\n}\n```'],
  ])('reads the result block written on %s', (_name, block) => {
    expect(agentDecision(`Looked at the change.\n${block}`)).toBe('ok');
  });
});
