import 'reflect-metadata';
import { mkdir, writeFile } from 'fs/promises';
import { join } from 'path';
import { AppConfig } from '../config/env/env';
import { attachmentsDir } from '../history/files/run-paths';
import { storeRun } from './store-run.spec-helpers';
import { getRepositoryToken } from '@nestjs/typeorm';
import type { Socket } from 'socket.io-client';
import type { Repository } from 'typeorm';
import type { RawLogEvent } from '../contract/readable-log/raw-page';
import type { StepEventDraft } from '../contract/steps/step-events';
import type { ListPart } from '../contract/views/live';
import { RunEntity } from '../history/entities';
import { StepEventLog } from '../history/documents/step-event.log';
import type { StepView } from '../contract/api';
import type { ConversationView } from '../contract/backlog/plan-chat';
import type { StepEvent } from '../contract/steps/step-events';
import { AgentCallRepository } from '../history/agent-calls/agent-call.repository';
import { seedCall } from '../history/agent-calls/agent-call.spec-helpers';
import { DocumentRepository } from '../history/documents/document.repository';
import { RunRepository } from '../history/runs/run.repository';
import { VisitRepository } from '../history/visits/visit.repository';
import { writeRunState } from '../history/run-state';
import { LiveHub } from '../live/live.hub';
import { connect, fakeBatchTimer, HeldRunPage, pass, watch } from './live-clients.spec-helpers';
import { remember, visit } from './runs.spec-helpers';
import { createTestApp, type TestApp } from './test-app';

const KEY = 'PROJ-910';

function stored(seq: number, step: string): StepEvent {
  return {
    payloadVersion: 1,
    eventId: `event-${seq}`,
    runId: 1,
    attemptId: 'attempt-1',
    step,
    seq,
    occurredAt: '2026-01-01T00:00:00.000Z',
    parentSpanId: null,
    kind: 'attempt.finished',
    route: 'ok',
    summary: 'done',
  } as StepEvent;
}

describe('the run page follows its run', () => {
  let app: TestApp;
  const sockets: Socket[] = [];

  beforeEach(async () => {
    fakeBatchTimer();
    app = await createTestApp({ socket: true });
  });

  afterEach(async () => {
    jest.useRealTimers();
    for (const socket of sockets.splice(0)) socket.close();
    await app.close();
  });

  const runs = () => app.app.get(RunRepository);
  const documents = () => app.app.get(DocumentRepository);
  const hub = () => app.app.get(LiveHub);

  async function start(): Promise<{ page: HeldRunPage; socket: Socket }> {
    await remember(runs(), documents(), KEY, 'implement', 'running');
    const page = new HeldRunPage(app, KEY);
    const socket = await page.open(sockets);
    return { page, socket };
  }

  /** The client is away while `change` happens, then connects again and asks to watch the run. */
  async function awayDuring(socket: Socket, change: () => Promise<void>): Promise<void> {
    socket.disconnect();
    await change();
    await connect(socket);
    await pass();
  }

  async function moveTo(status: string, currentStep: string): Promise<void> {
    const run = (await runs().findRun(KEY))!;
    writeRunState(run, { status, currentStep });
    await storeRun(runs(), run);
  }

  /** One more model request of the open visit: its row is saved first, then the stream tells the page. */
  const spend = async (usd: number) => {
    await seedCall(app.app.get(AgentCallRepository), { runKey: KEY, step: 'implement', usd, input: 100, output: 50 });
    hub().log({ key: KEY, step: 'implement', body: 'working\n', usage: { tokensIn: 100, tokensOut: 50, usd } });
  };

  it('shows the header status after a step change, and after a reconnect as a fresh read does', async () => {
    const { page, socket } = await start();
    expect(page.flow?.status).toBe('running');

    await moveTo('running', 'code-review');
    await pass();
    expect(page.flow).toMatchObject({ status: 'running', currentStep: 'code-review' });

    await awayDuring(socket, () => moveTo('done', 'done'));
    const fresh = await page.read();
    expect(fresh.status).toBe('done');
    expect(page.flow).toMatchObject({ status: fresh.status, currentStep: fresh.currentStep, revision: fresh.revision });
  });

  it('shows tokens and usd after a log with usage, and after a reconnect as a fresh read does', async () => {
    const { page, socket } = await start();

    await spend(0.5);
    await pass();
    expect(page.flow?.metrics).toMatchObject({ tokens: 150, usd: 0.5 });

    await awayDuring(socket, () => spend(0.75));
    const fresh = await page.read();
    expect(fresh.metrics).toMatchObject({ tokens: 300, usd: 1.25 });
    expect(page.flow?.metrics).toMatchObject({ tokens: fresh.metrics.tokens, usd: fresh.metrics.usd });
  });

  it('shows the board after a step change, and after a reconnect as a fresh read does', async () => {
    const { page, socket } = await start();
    const current = (phases: NonNullable<typeof page.flow>['phases']) =>
      phases.flatMap((phase) => phase.steps).find((step) => step.current)?.name;
    expect(current(page.flow!.phases)).toBe('implement');

    await moveTo('running', 'checks');
    await pass();
    expect(current(page.flow!.phases)).toBe('checks');

    await awayDuring(socket, () => moveTo('running', 'commit'));
    const fresh = await page.read();
    expect(current(fresh.phases)).toBe('commit');
    expect(page.flow?.phases).toEqual(fresh.phases);
  });

  it('moves the held revision on a step change, so the step reread shows the new visit, and shows a log line', async () => {
    const { page, socket } = await start();
    const before = page.flow!.revision;
    const stored = async () =>
      (await page.readStep<StepView>('implement')).visits.filter((item) => item.key.startsWith('visit-'));
    expect(await stored()).toHaveLength(0);

    const run = (await runs().findRun(KEY))!;
    writeRunState(run, { status: 'running', currentStep: 'checks' });
    await app.app.get(VisitRepository).finalize(run.activeAttempt, run, visit('implement', 'done'));
    await pass();
    expect(page.flow!.revision).toBeGreaterThan(before);
    expect(await stored()).toHaveLength(1);

    hub().log({ key: KEY, step: 'checks', body: 'running the checks\n' });

    await pass();
    expect(page.logOf('checks')?.body).toBe('running the checks\n');

    await awayDuring(socket, () => moveTo('running', 'commit'));
    expect(page.flow!.revision).toBe((await page.read()).revision);
  });

  it('shows the lines of a check command from its log, each command on its own', async () => {
    const { page, socket } = await start();

    hub().log({ key: KEY, step: 'checks', command: 0, at: 0, text: 'lint ok\n' });

    await pass();
    hub().log({ key: KEY, step: 'checks', command: 1, at: 0, text: 'tests start\n' });
    await pass();
    hub().log({ key: KEY, step: 'checks', command: 1, at: 12, text: 'tests pass\n' });
    await pass();
    expect(page.logOf('checks', 0)?.body).toBe('lint ok\n');
    expect(page.logOf('checks', 1)?.body).toBe('tests start\ntests pass\n');

    await awayDuring(socket, async () => undefined);
    hub().log({ key: KEY, step: 'checks', command: 1, at: 23, text: 'tests pass again\n' });
    await pass();
    expect(page.logOf('checks', 1)?.body).toBe('tests start\ntests pass\ntests pass again\n');
  });

  it('shows the latest line of a waiting check command, which replaces the one before', async () => {
    const { page } = await start();

    hub().log({ key: KEY, step: 'checks', command: 2, body: 'waiting for a free check slot (2 ahead)\n' });
    await pass();
    expect(page.logOf('checks', 2)?.body).toBe('waiting for a free check slot (2 ahead)\n');

    hub().log({ key: KEY, step: 'checks', command: 2, body: 'waiting for a free check slot (1 ahead)\n' });
    await pass();
    expect(page.logOf('checks', 2)?.body).toBe('waiting for a free check slot (1 ahead)\n');
  });

  it('sends a conversation message with the whole conversation first, then only what a document write changed', async () => {
    const { socket } = await start();
    const message = (text: string) => ({
      key: `message-${text}`,
      role: 'person',
      text,
      at: '2026-11-21T10:00:00Z',
      state: 'taken',
    });
    const write = async (...texts: string[]) =>
      documents().putDocument(
        (await runs().findRun(KEY))!,
        'plan_chat',
        JSON.stringify({ entries: texts.map(message), revisions: [] }),
      );

    await write('first');
    const first = (await watch(socket, 'conversation', KEY)) as { part: { view: ConversationView } };
    expect(first.part.view.entries.map((entry) => entry.text)).toEqual(['first']);

    const next = new Promise<{ part: { changed: Partial<ConversationView> } }>((resolve) =>
      socket.once('conversation', resolve),
    );
    await write('first', 'second');
    await pass();
    expect(Object.keys((await next).part.changed)).toEqual(['entries']);
  });

  it('shows the latest log of a step at once, and goes on showing logs after a reconnect', async () => {
    const { page, socket } = await start();

    hub().log({ key: KEY, step: 'implement', at: 0, text: 'one\n' });

    await pass();
    hub().log({ key: KEY, step: 'implement', at: 4, text: 'two\n' });
    await pass();
    expect(page.logs.map((entry) => entry.body)).toEqual(['one\ntwo\n']);

    await awayDuring(socket, async () => undefined);
    hub().log({ key: KEY, step: 'implement', at: 8, text: 'three\n' });
    await pass();
    expect(page.logOf('implement')?.body).toBe('one\ntwo\nthree\n');
  });

  it('shows the events timeline once the 500 ms window ends, as one appended part per step', async () => {
    const { page, socket } = await start();

    hub().appended({ key: KEY, events: [stored(1, 'implement')] });
    hub().appended({ key: KEY, events: [stored(2, 'implement'), stored(3, 'commit')] });
    await jest.advanceTimersByTimeAsync(499);
    expect(page.events).toEqual([]);
    await jest.advanceTimersByTimeAsync(1);
    await pass();
    expect(page.events).toEqual([
      { key: KEY, step: 'implement', part: { appended: [stored(1, 'implement'), stored(2, 'implement')] } },
      { key: KEY, step: 'commit', part: { appended: [stored(3, 'commit')] } },
    ]);

    await awayDuring(socket, async () => undefined);
    hub().appended({ key: KEY, events: [stored(4, 'implement')] });
    await jest.advanceTimersByTimeAsync(500);
    await pass();
    expect(page.events.at(-1)?.part).toEqual({ appended: [stored(4, 'implement')] });
  });

  it('sends the events a step stores as an appended part, and the new blocks to a transcript watcher of its attempt', async () => {
    const { page, socket } = await start();
    const run = (await runs().findRun(KEY))!;
    await app.app
      .get<Repository<RunEntity>>(getRepositoryToken(RunEntity))
      .update({ id: run.id }, { activeAttempt: 'attempt-1' });
    const log = app.app.get(StepEventLog);
    const draft = (text: string): StepEventDraft => ({
      payloadVersion: 1,
      eventId: `event-${text}`,
      runId: run.id,
      attemptId: 'attempt-1',
      step: 'implement',
      occurredAt: '2026-01-01T00:00:00.000Z',
      parentSpanId: null,
      kind: 'agent.message',
      text,
      chars: text.length,
    });
    await log.append([draft('one')]);
    const first = (await watch(socket, 'transcript', { key: KEY, step: 'implement', attempt: 'attempt-1' })) as {
      part: ListPart<RawLogEvent>;
    };
    expect('items' in first.part && first.part.items.map((entry) => entry.event.seq)).toEqual([1]);
    const next = new Promise<{ part: ListPart<RawLogEvent> }>((resolve) => socket.once('transcript', resolve));

    await log.append([draft('two')]);
    await jest.advanceTimersByTimeAsync(500);
    await pass();

    const sent = page.events.at(-1)?.part;
    expect(sent && 'appended' in sent && sent.appended.map((event) => event.seq)).toEqual([1, 2]);
    const added = (await next).part;
    expect(added && 'appended' in added && added.appended.map((entry) => entry.event.seq)).toEqual([2]);
  });

  it('shows the files of the run in its view, and a step watcher gets the whole step first, then the parts after a visit', async () => {
    const { page } = await start();
    expect(page.flow?.files).toEqual((await page.read()).files);

    const config = app.app.get(AppConfig);
    await mkdir(attachmentsDir(config, KEY), { recursive: true });
    await writeFile(join(attachmentsDir(config, KEY), 'brief.pdf'), 'pdf');
    await moveTo('running', 'checks');
    await pass();
    expect(page.flow?.files.attachments.map((file) => file.name)).toEqual(['brief.pdf']);
    expect(page.flow?.files).toEqual((await page.read()).files);

    const socket = sockets[0];
    const first = (await watch(socket, 'step', [{ key: KEY, step: 'implement' }])) as { part: { view: StepView } };
    expect(first.part.view.visits).toHaveLength(0);
    const next = new Promise<{ part: unknown }>((resolve) => socket.once('step', resolve));
    const run = (await runs().findRun(KEY))!;
    await app.app.get(VisitRepository).finalize(run.activeAttempt, run, visit('implement', 'done'));
    await pass();
    const part = (await next).part as { changed: Partial<StepView> };
    expect(part.changed.visits).toHaveLength(1);
  });
});
