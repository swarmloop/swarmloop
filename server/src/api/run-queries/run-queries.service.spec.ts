import 'reflect-metadata';
import { getRepositoryToken } from '@nestjs/typeorm';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { DataSource, type Repository } from 'typeorm';
import type { StepEventDraft } from '../../contract/steps/step-events';
import type { ListPart } from '../../contract/views/live';
import type { RawLogEvent } from '../../contract/readable-log/raw-page';
import { RunEntity } from '../../history/entities';
import { StepEventLog } from '../../history/documents/step-event.log';
import { RunRepository } from '../../history/runs/run.repository';
import { writeRunState } from '../../history/run-state';
import { LiveHub } from '../../live/live.hub';
import { RunQueriesService } from './run-queries.service';
import { LiveWatches } from '../../live/watch-registry';
import { save } from '../../testing/runs.spec-helpers';
import { meterDatabase } from '../database-meter.spec-helpers';
import { seededBoot } from '../runs-boot.spec-helpers';

const ATTEMPT = 'attempt-1';

function message(runId: number, text: string): StepEventDraft {
  return {
    payloadVersion: 1,
    eventId: `event-${text}`,
    runId,
    attemptId: ATTEMPT,
    step: 'implement',
    occurredAt: '2026-01-01T00:00:00.000Z',
    parentSpanId: null,
    kind: 'agent.message',
    text,
    chars: text.length,
  };
}

describe('the transcript watch', () => {
  it('sends the last page first, then only the redacted events after the last seq sent', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-transcript-watch-'));
    const app = await seededBoot(root);
    try {
      const run = await save(app.get(RunRepository), 'proj-9', 'implement', 'running');
      await app
        .get<Repository<RunEntity>>(getRepositoryToken(RunEntity))
        .update({ id: run.id }, { activeAttempt: ATTEMPT });
      const log = app.get(StepEventLog);
      await log.append([message(run.id, 'one'), message(run.id, 'two')]);

      const watches = app.get(LiveWatches);
      const received: Array<{ part: ListPart<RawLogEvent> }> = [];
      watches.connect({ id: 'socket-1', login: null, emit: (_event, payload) => received.push(payload as never) });
      const query = { key: 'proj-9', step: 'implement', attempt: ATTEMPT };
      await watches.watch('socket-1', 'transcript', query);
      expect(received.map((entry) => 'items' in entry.part && entry.part.items.map((item) => item.event.seq))).toEqual([
        [1, 2],
      ]);

      await watches.refresh('transcript');
      expect(received).toHaveLength(1);

      await log.append([message(run.id, 'three'), message(run.id, 'token=ghp_abcdefghijklmnopqrstuvwxyz0123456789')]);
      await watches.refresh('transcript');
      expect(received).toHaveLength(2);
      const part = received[1].part;
      expect('appended' in part && part.appended.map((item) => item.event.seq)).toEqual([3, 4]);
      expect(JSON.stringify(part)).not.toContain('ghp_abcdefghijklmnopqrstuvwxyz0123456789');
    } finally {
      await app.close();
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe('the run page builds', () => {
  let root: string;
  let app: Awaited<ReturnType<typeof seededBoot>>;
  let service: RunQueriesService;

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'swarmloop-run-page-builds-'));
    app = await seededBoot(root);
    service = app.get(RunQueriesService);
  });

  afterAll(async () => {
    await app.close();
    await rm(root, { recursive: true, force: true });
  });

  it('gives two reads of one run at once the same build, as the socket and the GET make them', async () => {
    await save(app.get(RunRepository), 'proj-1', 'implement', 'running');
    const [first, second] = await Promise.all([service.flowWithNotes('proj-1'), service.flowWithNotes('proj-1')]);
    expect(second).toBe(first);
    expect(first.view.status).toBe('running');
  });

  it('starts a new build after a change of the run is announced, whatever the change is', async () => {
    await save(app.get(RunRepository), 'proj-2', 'implement', 'running');
    const before = service.flowWithNotes('proj-2');
    app.get(LiveHub).changed({ kind: 'run', key: 'proj-2', columns: [] });
    const after = service.flowWithNotes('proj-2');
    expect(after).not.toBe(before);
    await Promise.all([before, after]);
  });

  it('gives a read after a write to the run its new state', async () => {
    await save(app.get(RunRepository), 'proj-5', 'implement', 'running');
    const before = service.flowWithNotes('proj-5');
    await app.get(RunRepository).change('proj-5', (run) => {
      writeRunState(run, { status: 'failed', currentStep: 'implement' });
    });
    const after = await service.flowWithNotes('proj-5');
    expect(after.view.status).toBe('failed');
    await before;
  });

  it('starts a new build after an announcement of new events for the run', async () => {
    await save(app.get(RunRepository), 'proj-3', 'implement', 'running');
    const before = service.flowWithNotes('proj-3');
    app.get(LiveHub).appended({ key: 'proj-3', events: [] });
    const after = service.flowWithNotes('proj-3');
    expect(after).not.toBe(before);
    await Promise.all([before, after]);
  });

  it('starts a new build after an announcement of a spend for the run', async () => {
    await save(app.get(RunRepository), 'proj-6', 'implement', 'running');
    const before = service.flowWithNotes('proj-6');
    app.get(LiveHub).log({ key: 'proj-6', step: 'implement', usage: { tokensIn: 1, tokensOut: 1, usd: 0.01 } });
    const after = service.flowWithNotes('proj-6');
    expect(after).not.toBe(before);
    await Promise.all([before, after]);
  });

  it('keeps nothing after a build ended: a later read builds again', async () => {
    await save(app.get(RunRepository), 'proj-4', 'implement', 'running');
    const first = await service.flowWithNotes('proj-4');
    expect(await service.flowWithNotes('proj-4')).not.toBe(first);
  });
});

describe('the reads of the brief of a run', () => {
  it('gives the whole prompt on the brief route and reads none of it for the conversation and the events route', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-run-brief-reads-'));
    const app = await seededBoot(root);
    try {
      await save(app.get(RunRepository), 'proj-long', 'implement', 'running');
      const prompt = `Add a filter\n${'Details of the change. '.repeat(100)}\nTAIL-MARKER`;
      const data = app.get(DataSource);
      await data.query(`UPDATE runs SET prompt = $1 WHERE key = 'proj-long'`, [prompt]);
      const queries = app.get(RunQueriesService);
      const meter = meterDatabase(data);

      expect((await queries.brief('proj-long')).brief.text).toContain('TAIL-MARKER');
      const conversation = await meter.measure(() => queries.conversation('proj-long'));
      const events = await meter.measure(() => queries.stepEventPage('proj-long', {}));

      expect(conversation.strings.filter((text) => text.includes('TAIL-MARKER'))).toEqual([]);
      expect(events.strings.filter((text) => text.includes('TAIL-MARKER'))).toEqual([]);
      await expect(queries.stepEventPage('proj-missing', {})).rejects.toThrow('proj-missing is missing');
    } finally {
      await app.close();
      await rm(root, { recursive: true, force: true });
    }
  });
});
