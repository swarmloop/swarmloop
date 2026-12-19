import 'reflect-metadata';
import { getRepositoryToken } from '@nestjs/typeorm';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import type { Repository } from 'typeorm';
import type { StepEventDraft } from '../../contract/steps/step-events';
import type { ListPart } from '../../contract/views/live';
import type { RawLogEvent } from '../../contract/readable-log/raw-page';
import { RunEntity } from '../../history/entities';
import { StepEventLog } from '../../history/documents/step-event.log';
import { RunRepository } from '../../history/runs/run.repository';
import { LiveWatches } from '../../live/watch-registry';
import { save } from '../../testing/runs.spec-helpers';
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
