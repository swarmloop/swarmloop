import { utimesSync } from 'fs';
import { readFile } from 'fs/promises';
import { repositoryDatabase } from '../repository.spec-helpers';
import { StepEventLog } from '../documents/step-event.log';
import { logEventOfAnyRuntime } from '../../integrations/agent-runtime/agent-runtime.registry';
import { RunRepository } from '../runs/run.repository';
import { OutputImport } from './output-import';
import { legacyFile, listedFile, seedFinishedRun } from './upgrade.spec-helpers';

const line = (record: unknown) => `${JSON.stringify(record)}\n`;

/** A Claude stream: a message and a tool call that ends with its output, then the result and the end line. */
const STREAM = [
  line({
    type: 'assistant',
    message: {
      content: [
        { type: 'text', text: 'I will read the file.' },
        { type: 'tool_use', id: 'tu-1', name: 'Read', input: { file_path: '/work/demo/src/field.ts' } },
      ],
    },
  }),
  line({ type: 'thinking', subtype: 'delta', text: 'Reading.' }),
  line({ type: 'thinking', subtype: 'completed' }),
  line({
    type: 'user',
    message: { content: [{ type: 'tool_result', tool_use_id: 'tu-1', content: 'export const field = 1;' }] },
  }),
  line({ type: 'result', result: 'Done.' }),
  'process exited 0\n',
].join('');

describe('OutputImport', () => {
  let db: Awaited<ReturnType<typeof repositoryDatabase>>;
  let events: StepEventLog;
  let upgrade: OutputImport;
  let runId: number;

  beforeEach(async () => {
    db = await repositoryDatabase();
    events = db.app.get(StepEventLog);
    upgrade = new OutputImport(events, logEventOfAnyRuntime);
    await seedFinishedRun(db, 'run-1', 1);
    runId = (await db.app.get(RunRepository).findRun('run-1'))!.id;
  });

  afterEach(() => db.close());

  const output = async (body: string, fields: object = {}, key = 'run-1') => {
    const run = await db.app.get(RunRepository).findRun(key);
    const path = legacyFile(db, `${key}-implement-att-1-output.txt`, body);
    return listedFile(path, { kind: 'output', key, step: 'implement', attemptId: 'att-1', run, ...fields });
  };
  const now = () => db.clock.now();

  it('stores the blocks of the file as events of its attempt, with tool outputs apart', async () => {
    const file = await output(STREAM);
    expect(await upgrade.run([file], 7, now())).toEqual([file]);
    const raw = await events.rawPage(runId, 'implement', 'att-1');
    expect(raw.events.map((item) => [item.event.kind, item.output])).toEqual([
      ['agent.message', null],
      ['agent.tool', 'export const field = 1;'],
      ['agent.block', null],
      ['agent.block', null],
      ['agent.block', null],
    ]);
    expect(await events.hasResult(runId, 'implement', 'att-1')).toBe(true);
  });

  it('stamps the events with the time the file was last written', async () => {
    const file = await output(STREAM);
    utimesSync(file.path, new Date('2026-11-01T10:00:00.000Z'), new Date('2026-11-01T10:00:00.000Z'));
    await upgrade.run([file], 7, now());
    expect((await events.rawPage(runId, 'implement', 'att-1')).events[0].event.occurredAt).toBe(
      '2026-11-01T10:00:00.000Z',
    );
  });

  it('counts a resumed chat once, whatever launch markers its file holds', async () => {
    const file = await output(`process started\n${STREAM}process started\n`);
    await upgrade.run([file], 7, now());
    const raw = await events.rawPage(runId, 'implement', 'att-1');
    expect(raw.events.map((item) => item.event.kind)).toEqual([
      'agent.message',
      'agent.tool',
      'agent.block',
      'agent.block',
      'agent.block',
    ]);
    expect(await events.agentText(runId, 'implement', 'att-1')).toEqual(['I will read the file.']);
  });

  it('replaces the agent events the attempt had and keeps its other events', async () => {
    const draft = { payloadVersion: 1, eventId: 'e', runId, attemptId: 'att-1', step: 'implement' } as const;
    await events.append([
      { ...draft, occurredAt: 'x', parentSpanId: null, kind: 'agent.message', text: 'old', chars: 3 },
      { ...draft, occurredAt: 'x', parentSpanId: null, kind: 'attempt.finished', route: 'ok', summary: 's' },
    ] as never);
    const file = await output(STREAM);
    await upgrade.run([file], 7, now());
    await upgrade.run([file], 7, now());
    expect(await events.agentText(runId, 'implement', 'att-1')).toEqual(['I will read the file.']);
    const kinds = (await events.page(runId, {})).events.map((event) => event.kind);
    expect(kinds).toContain('attempt.finished');
  });

  it('does not read the file of a run past retention', async () => {
    await seedFinishedRun(db, 'run-old', 40);
    const file = await output(STREAM, {}, 'run-old');
    expect(await upgrade.run([file], 7, now())).toEqual([]);
    expect(await events.agentText(file.run!.id, 'implement', 'att-1')).toEqual([]);
  });

  it('reads every run when retention is never', async () => {
    await seedFinishedRun(db, 'run-old', 400);
    const file = await output(STREAM, {}, 'run-old');
    expect(await upgrade.run([file], null, now())).toEqual([file]);
  });

  it('leaves a file whose step does not resolve, and one of a planner or an orphan, to the caller', async () => {
    const unresolved = await output(STREAM, { kind: 'unresolved' });
    const orphan = await output(STREAM, { run: null, orphan: true });
    expect(await upgrade.run([unresolved, orphan], 7, now())).toEqual([]);
    expect(await readFile(unresolved.path, 'utf8')).toBe(STREAM);
  });

  it('keeps the events it had when a file holds nothing', async () => {
    await upgrade.run([await output(STREAM)], 7, now());
    const empty = await output('');
    expect(await upgrade.run([empty], 7, now())).toEqual([empty]);
    expect(await events.agentText(runId, 'implement', 'att-1')).toEqual(['I will read the file.']);
  });

  it('files a no-attempt output under the attempt with no name', async () => {
    const file = await output(STREAM, { attemptId: null });
    await upgrade.run([file], 7, now());
    expect(await events.agentText(runId, 'implement', '')).toEqual(['I will read the file.']);
  });
});
