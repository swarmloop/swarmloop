import { plainLogMessages } from './readable-log';
import { AgentWorkFeed } from './work-feed';
import { logEventOfAnyRuntime } from '../../integrations/agent-runtime/agent-runtime.registry';

describe('readableLog', () => {
  it('reads a shell log or a note as plain blocks, one per line', () => {
    expect(plainLogMessages('waiting for output\n$ npm ci\n')).toEqual([
      { type: 'status', text: 'waiting for output', code: null },
      { type: 'note', text: '$ npm ci', code: null },
    ]);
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
