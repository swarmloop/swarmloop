import { AgentWorkFeed } from '../../../contract/readable-log/work-feed';
import { logEventOfAnyRuntime } from '../../../integrations/agent-runtime/agent-runtime.registry';
import type { StepEventDraft } from '../../../contract/steps/step-events';
import { FakeClock } from '../../../core/fake-clock.spec-helpers';
import { runInStepScope } from '../../../core/output/step-event-scope';
import { recordWork } from './launch-work';

const STREAM =
  [
    { type: 'thinking', text: 'Plan it.' },
    {
      type: 'assistant',
      message: {
        content: [
          { type: 'text', text: 'Running tests.' },
          { type: 'tool_use', id: 'a', name: 'Bash', input: { command: 'npm test' } },
        ],
      },
    },
    {
      type: 'user',
      message: { content: [{ type: 'tool_result', tool_use_id: 'a', content: 'Exit code 1\nboom', is_error: true }] },
    },
    { type: 'result', result: 'Running tests.\nFailed.' },
  ]
    .map((record) => JSON.stringify(record))
    .join('\n') + '\nprocess exited 0\n';

describe('recordWork', () => {
  it('records thinking, a message, a tool with its output beside it, a result and the end line, in order', async () => {
    const seen: Array<{ event: StepEventDraft; output?: string }> = [];
    const sink = (event: StepEventDraft, output?: string): Promise<void> => {
      seen.push({ event, output });
      return Promise.resolve();
    };
    await runInStepScope(
      { runId: 1, attemptId: 'a', step: 'implement', root: '/', clock: new FakeClock(), sink },
      () => {
        const feed = new AgentWorkFeed(['/work/demo'], logEventOfAnyRuntime, () => 0);
        [...feed.push(STREAM), ...feed.finish()].forEach(recordWork);
        return Promise.resolve();
      },
    );
    expect(seen.map(({ event }) => event.kind)).toEqual([
      'agent.block',
      'agent.message',
      'agent.tool',
      'agent.block',
      'agent.block',
    ]);
    expect(seen.map(({ event }) => (event.kind === 'agent.block' ? [event.block, event.text] : null))).toEqual([
      ['thinking', 'Plan it.'],
      null,
      null,
      ['result', 'Failed.'],
      ['status', 'process exited 0'],
    ]);
    expect(seen[2].output).toBe('Exit code 1\nboom');
    expect(seen.filter(({ output }) => output !== undefined)).toHaveLength(1);
    expect(JSON.stringify(seen.map(({ event }) => event))).not.toContain('Exit code 1');
  });
});
