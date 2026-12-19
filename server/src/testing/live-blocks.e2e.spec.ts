import 'reflect-metadata';
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import type { LiveLogPart } from '../contract/views/live';
import { applyLogPart, type ShownLog } from '../contract/views/live-parts';
import type { StepEventPage } from '../contract/steps/step-events';
import { start } from '../agent/run/runner.spec-helpers';
import { runInStepScope } from '../core/output/step-event-scope';
import { FakeClock } from '../core/fake-clock.spec-helpers';
import type { StepEventDraft } from '../contract/steps/step-events';
import { checkOutputPath } from '../core/output/check-output';
import { ShellLive } from '../environment/project/shell-live';
import { DocumentRepository } from '../history/documents/document.repository';
import { RunRepository } from '../history/runs/run.repository';
import { LiveHub } from '../live/live.hub';
import { createFlowHarness } from './flow-harness';
import { remember } from './runs.spec-helpers';
import type { FakeAgentInput, FakeAgentRunner } from './test-app';

const KEY = 'PROJ-474';

const line = (record: unknown): string => `${JSON.stringify(record)}\n`;

/** A Claude stream: two messages around a tool call, the result and the end line. */
const STREAM = [
  line({ type: 'assistant', message: { content: [{ type: 'text', text: 'I will read the file.' }] } }),
  line({
    type: 'assistant',
    message: { content: [{ type: 'tool_use', id: 'tu-1', name: 'Read', input: { file_path: '/work/demo/a.ts' } }] },
  }),
  line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tu-1', content: 'export {};' }] } }),
  line({ type: 'result', result: 'Nothing to change.' }),
  'process exited 0\n',
].join('');

/** The agent of the step prints its stream as a process does: the app reads it through the launch's parser. */
class Streaming implements FakeAgentRunner {
  readonly steps: string[] = [];

  run(step: string, input: FakeAgentInput): Promise<undefined> {
    this.steps.push(step);
    mkdirSync(dirname(input.outputFile), { recursive: true });
    writeFileSync(input.outputFile, STREAM);
    return Promise.resolve(undefined);
  }
}

describe('the blocks of a running agent step reach the page', () => {
  it('announces the events of the step with their seq, and stores no output file', async () => {
    const flow = await createFlowHarness(KEY, { runner: new Streaming() });
    try {
      const pushed: number[] = [];
      const stop = flow.app.app
        .get(LiveHub)
        .onEvents((entry) =>
          pushed.push(...entry.events.filter((event) => event.step === 'research').map((event) => event.seq)),
        );
      await remember(flow.app.app.get(RunRepository), flow.app.app.get(DocumentRepository), KEY, 'research', 'waiting');
      await flow.app.pipeline.step('research', KEY);
      stop();

      const read = async (after: number): Promise<StepEventPage> => {
        const response = await fetch(`${flow.app.url}/runs/${KEY}/events?step=research&after=${after}`, {
          headers: flow.app.auth,
        });
        return (await response.json()) as StepEventPage;
      };
      const all = (await read(0)).events;
      const blocks = all.filter((event) => event.kind === 'agent.message' || event.kind === 'agent.tool');
      expect(blocks.map((event) => event.kind)).toEqual(['agent.message', 'agent.tool']);

      // A page that holds the events up to the first message reads one page after that seq and gets only what came after it.
      expect(pushed.length).toBeGreaterThan(0);
      expect(pushed).toEqual([...pushed].sort((a, b) => a - b));
      const held = blocks[0].seq;
      const after = (await read(held)).events;
      expect(after.map((event) => event.seq)).toEqual(
        all.filter((event) => event.seq > held).map((event) => event.seq),
      );
      expect(after.map((event) => event.kind)).toContain('agent.tool');
      expect(after.map((event) => event.seq)).not.toContain(held);
      expect(pushed.at(-1)).toBe(all.at(-1)?.seq);

      const data = join(flow.app.root, 'data');
      expect(existsSync(data) ? readdirSync(data).filter((name) => name.endsWith('-output.txt')) : []).toEqual([]);
    } finally {
      await flow.close();
    }
  });
});

describe('a shell step log still follows by byte offset', () => {
  it('sends each part from where the file stands, in bytes, and a page that applies them holds the file', async () => {
    const flow = await createFlowHarness(KEY);
    try {
      const hub = flow.app.app.get(LiveHub);
      const parts: LiveLogPart[] = [];
      hub.onLog((entry) => 'at' in entry && parts.push(entry));
      const file = checkOutputPath(flow.app.root, KEY, 'checks', 'att-1', 0);
      const shell = new ShellLive(flow.app.clock, hub, { key: KEY, step: 'checks', command: 0 }, []);
      const written: string[] = [];
      for (const text of ['café\n', 'two\n']) {
        written.push(text);
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, written.join(''));
        shell.written(text);
        shell.show(true);
      }

      expect(parts.map((part) => [part.at, part.text])).toEqual([
        [0, 'café\n'],
        [6, 'two\n'],
      ]);
      let shown: ShownLog | undefined;
      for (const part of parts) {
        const next = applyLogPart(shown, part);
        if (next === 'gap') throw new Error('gap');
        shown = next;
      }
      expect(shown?.text).toBe('café\ntwo\n');
      expect(shown?.end).toBe(statSync(file).size);
    } finally {
      await flow.close();
    }
  });
});

describe('a relaunch in the same chat', () => {
  it('adds one agent.relaunched event, resends no earlier output and leaves no output file', async () => {
    const events: StepEventDraft[] = [];
    const chunks: string[] = [];
    const sink = (event: StepEventDraft): Promise<void> => {
      events.push(event);
      return Promise.resolve();
    };
    const first = `${JSON.stringify({ session_id: 'chat-9' })}\n${JSON.stringify({ type: 'thinking', text: 'first-stream' })}\n`;
    const second = `${JSON.stringify({ type: 'result', result: 'second-stream\nsummary:\n- done\n' })}\n`;
    const { root } = await runInStepScope(
      { runId: 1, attemptId: 'attempt-1', step: 'implement', root: '/', clock: new FakeClock(), sink },
      () =>
        start('live-blocks-relaunch', [{ chunks: [first] }, { chunks: [second] }], {
          resumeChatId: null,
          timeLimitMs: 0,
          onOutput: (chunk) => chunks.push(chunk),
        }),
    );

    expect(events.filter((event) => event.kind === 'agent.relaunched')).toMatchObject([{ chatId: 'chat-9' }]);
    const streamed = chunks.join('');
    expect(streamed.split('first-stream')).toHaveLength(2);
    expect(streamed.split('second-stream')).toHaveLength(2);
    const data = join(root, 'data');
    const written = existsSync(data) ? readdirSync(data, { recursive: true }).map(String) : [];
    expect(written.filter((name) => name.endsWith('-output.txt'))).toEqual([]);
  });
});
