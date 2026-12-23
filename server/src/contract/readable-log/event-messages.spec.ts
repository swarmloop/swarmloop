import type { StepEvent } from '../steps/step-events';
import { eventMessages } from './event-messages';
import { logMessages } from './readable-log';
import { AgentWorkFeed, type AgentWork } from './work-feed';
import { logEventOfAnyRuntime } from '../../integrations/agent-runtime/agent-runtime.registry';

function lines(...records: object[]): string {
  return records.map((record) => `${JSON.stringify(record)}\n`).join('');
}

/** The work of a stream as the stored events and outputs of one attempt, the way recordWork stores it. */
function storedOf(stream: string): { event: StepEvent; output: string | null }[] {
  let tick = 0;
  const feed = new AgentWorkFeed(['/work/demo'], logEventOfAnyRuntime, () => (tick += 10));
  const work: AgentWork[] = [...feed.push(stream), ...feed.finish()];
  return work.map((item, index) => {
    const base = {
      payloadVersion: 1,
      eventId: `e${index}`,
      runId: 1,
      attemptId: 'a',
      step: 'implement',
      seq: index + 1,
    };
    const rest = { occurredAt: '2026-01-01T00:00:00.000Z', parentSpanId: null };
    if (item.kind === 'message') {
      return {
        event: { ...base, ...rest, kind: 'agent.message', text: item.text, chars: item.text.length } as StepEvent,
        output: null,
      };
    }
    if (item.kind === 'block') {
      const { kind: _kind, ...block } = item;
      return { event: { ...base, ...rest, kind: 'agent.block', ...block } as StepEvent, output: null };
    }
    const { kind: _kind, output, ...tool } = item;
    return {
      event: { ...base, ...rest, kind: 'agent.tool', ...tool } as StepEvent,
      output: output === '' ? null : output,
    };
  });
}

const CLAUDE =
  lines(
    { type: 'thinking', text: 'Plan it.' },
    {
      type: 'assistant',
      message: {
        content: [
          { type: 'text', text: 'Reading the file.' },
          { type: 'tool_use', id: 'a', name: 'Read', input: { file_path: '/work/demo/src/app.ts' } },
        ],
      },
    },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'a', content: '{"a":1}' }] } },
    {
      type: 'assistant',
      message: { content: [{ type: 'tool_use', id: 'b', name: 'Bash', input: { command: 'npm test' } }] },
    },
    {
      type: 'user',
      message: { content: [{ type: 'tool_result', tool_use_id: 'b', content: 'Exit code 2\nboom', is_error: true }] },
    },
    { type: 'error', message: 'rate limited' },
    { type: 'result', result: 'Reading the file.\nAll fixed.' },
  ) + 'process exited 0\n';

const CODEX =
  lines(
    { type: 'item.started', item: { id: 'c1', type: 'command_execution', command: 'ls' } },
    {
      type: 'item.completed',
      item: { id: 'c1', type: 'command_execution', command: 'ls', aggregated_output: 'a\nb\n', exit_code: 0 },
    },
    {
      type: 'item.completed',
      item: { id: 'c2', type: 'file_change', changes: [{ path: '/work/demo/x.ts', kind: 'update' }] },
    },
    { type: 'item.completed', item: { id: 'm', type: 'agent_message', text: 'Done.' } },
  ) + 'process exited 0\n';

const CURSOR =
  lines(
    { type: 'tool_call', subtype: 'started', tool_call: { grepToolCall: { args: { pattern: 'TODO', path: 'src' } } } },
    {
      type: 'tool_call',
      subtype: 'completed',
      tool_call: { grepToolCall: { args: { pattern: 'TODO', path: 'src' }, result: { success: { totalFiles: 3 } } } },
    },
    { type: 'tool_call', subtype: 'started', tool_call: { shellToolCall: { args: { command: 'git status' } } } },
    {
      type: 'tool_call',
      subtype: 'completed',
      tool_call: {
        shellToolCall: { args: { command: 'git status' }, result: { success: { stdout: 'clean', exitCode: 0 } } },
      },
    },
  ) + 'process killed: time limit\n';

describe('eventMessages', () => {
  it.each([
    ['claude', CLAUDE],
    ['codex', CODEX],
    ['cursor', CURSOR],
  ])('gives the same messages for the stored events of a %s stream as for the stream', (_name, stream) => {
    expect(eventMessages(storedOf(stream))).toEqual(logMessages(stream, logEventOfAnyRuntime));
    expect(logMessages(stream, logEventOfAnyRuntime).length).toBeGreaterThan(1);
  });

  it('gives nothing for a relaunch marker', () => {
    const event = {
      kind: 'agent.relaunched',
      reason: 'continued',
      chatId: 'c',
    } as unknown as StepEvent;
    expect(eventMessages([{ event, output: null }])).toEqual([]);
  });
});
