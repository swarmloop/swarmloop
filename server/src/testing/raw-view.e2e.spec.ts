import 'reflect-metadata';
import { mkdirSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { DocumentRepository } from '../history/documents/document.repository';
import { RunRepository } from '../history/runs/run.repository';
import { createFlowHarness } from './flow-harness';
import type { LogMessage } from '../contract/readable-log/readable-log';
import { rawViewOf } from './raw-view.spec-helpers';
import { remember } from './runs.spec-helpers';
import { expectGolden } from './step-trace.spec-helpers';
import type { FakeAgentInput, FakeAgentRunner } from './test-app';

const RECORDED = join(__dirname, 'recorded');
const KEY = 'PROJ-470';

const lines = (...records: unknown[]): string =>
  `${records.map((record) => (typeof record === 'string' ? record : JSON.stringify(record))).join('\n')}\n`;

const END = 'process exited 0';

/** One agent step's stream as each runtime writes it: thinking, a message, a tool call, a failed shell call, a notice, a result and the end line. */
const STREAMS: Record<string, string> = {
  claude: lines(
    { type: 'system', subtype: 'init' },
    { type: 'thinking', subtype: 'delta', text: 'I should read the file first.' },
    { type: 'thinking', subtype: 'completed' },
    {
      type: 'assistant',
      message: {
        content: [
          { type: 'text', text: 'I will read the file and run the tests.' },
          { type: 'tool_use', id: 'tu-1', name: 'Read', input: { file_path: '/work/demo/src/field.ts' } },
        ],
      },
    },
    {
      type: 'user',
      message: { content: [{ type: 'tool_result', tool_use_id: 'tu-1', content: 'export const field = 1;' }] },
    },
    {
      type: 'assistant',
      message: { content: [{ type: 'tool_use', id: 'tu-2', name: 'Bash', input: { command: 'npm test' } }] },
    },
    {
      type: 'user',
      message: {
        content: [{ type: 'tool_result', tool_use_id: 'tu-2', is_error: true, content: 'Exit code 2\nfield is not 2' }],
      },
    },
    { type: 'retry', subtype: 'api_retry', attempt: 2 },
    { type: 'result', result: 'The field test fails: it expects 2.' },
    END,
  ),
  codex: lines(
    { type: 'thread.started', thread_id: 'th-1' },
    { type: 'item.completed', item: { id: 'i-0', type: 'reasoning', text: 'check the field' } },
    { type: 'item.completed', item: { id: 'i-1', type: 'agent_message', text: 'I will run the tests.' } },
    { type: 'item.started', item: { id: 'i-2', type: 'command_execution', command: 'npm test', exit_code: null } },
    {
      type: 'item.completed',
      item: {
        id: 'i-2',
        type: 'command_execution',
        command: 'npm test',
        exit_code: 2,
        aggregated_output: 'field is not 2\n',
      },
    },
    { type: 'item.completed', item: { id: 'i-3', type: 'file_change', changes: [{ path: 'src/field.ts' }] } },
    { type: 'turn.failed', error: { message: 'stream disconnected, retrying' } },
    { type: 'item.completed', item: { id: 'i-4', type: 'agent_message', text: 'The field test fails: it expects 2.' } },
    { type: 'turn.completed', usage: { input_tokens: 10, output_tokens: 5 } },
    END,
  ),
  cursor: lines(
    { type: 'system', subtype: 'init' },
    { type: 'thinking', subtype: 'delta', text: 'Look at the field.' },
    { type: 'thinking', subtype: 'completed' },
    { type: 'assistant', message: { content: [{ type: 'text', text: 'I will run the tests.' }] } },
    {
      type: 'tool_call',
      subtype: 'started',
      tool_call: { shellToolCall: { args: { command: 'npm test' } } },
    },
    {
      type: 'tool_call',
      subtype: 'completed',
      tool_call: {
        shellToolCall: {
          args: { command: 'npm test' },
          result: { success: { exitCode: 2, stdout: 'field is not 2\n' } },
        },
      },
    },
    {
      type: 'tool_call',
      subtype: 'completed',
      tool_call: {
        readToolCall: { args: { path: '/work/demo/src/field.ts' }, result: { success: { totalFiles: 1 } } },
      },
    },
    { type: 'connection', subtype: 'reconnecting' },
    { type: 'result', result: 'The field test fails: it expects 2.' },
    END,
  ),
};

/** The agent of the step writes its stream where the log is read, as the runner does, and answers nothing: the app's blocks answer. */
class StreamWriter implements FakeAgentRunner {
  readonly steps: string[] = [];

  constructor(private readonly stream: string) {}

  run(step: string, input: FakeAgentInput): Promise<undefined> {
    this.steps.push(step);
    mkdirSync(dirname(input.outputFile), { recursive: true });
    writeFileSync(input.outputFile, this.stream);
    return Promise.resolve(undefined);
  }
}

/** One agent step of a run on `runtime` that streams its lines, and what the log view then shows. */
async function viewOf(runtime: string): Promise<LogMessage[]> {
  const flow = await createFlowHarness(KEY, {
    env: { AGENTS_PLAN: `${runtime}:model` },
    runner: new StreamWriter(STREAMS[runtime]),
  });
  try {
    await remember(flow.app.app.get(RunRepository), flow.app.app.get(DocumentRepository), KEY, 'research', 'waiting');
    await flow.app.pipeline.step('research', KEY);
    return await rawViewOf(flow.app, KEY, 'research');
  } finally {
    await flow.close();
  }
}

/** What each stream must show beyond its text: the notice its runtime reports, a failed shell call, and the end line. */
const NOTICE: Record<string, string> = { claude: 'retry', codex: 'turn.failed', cursor: 'connection' };

describe('the raw log view of one agent step, for each runtime stream', () => {
  it('shows every kind of block each runtime streams, as recorded', async () => {
    const views: Record<string, LogMessage[]> = {};
    for (const runtime of Object.keys(STREAMS)) {
      views[runtime] = await viewOf(runtime);
      const types = views[runtime].map((message) => message.type);
      expect(types).toEqual(expect.arrayContaining([NOTICE[runtime], 'shell', 'assistant', 'status']));
      expect(views[runtime].find((message) => message.type === 'status')?.text).toBe(END);
      expect(views[runtime].find((message) => message.type === 'shell')?.text).toContain('field is not 2');
      // Codex streams its reasoning as an item the view does not show.
      if (runtime !== 'codex') expect(types).toEqual(expect.arrayContaining(['thinking', 'result']));
    }
    expectGolden('raw-view', views, RECORDED);
  });
});
