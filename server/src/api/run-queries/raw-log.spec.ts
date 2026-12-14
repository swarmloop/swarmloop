import 'reflect-metadata';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { getRepositoryToken } from '@nestjs/typeorm';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import type { Repository } from 'typeorm';
import type { StepEventDraft } from '../../contract/steps/step-events';
import { AgentCallRepository } from '../../history/agent-calls/agent-call.repository';
import { seedCall } from '../../history/agent-calls/agent-call.spec-helpers';
import { RunEntity } from '../../history/entities';
import { StepEventLog } from '../../history/documents/step-event.log';
import { RunRepository } from '../../history/runs/run.repository';
import { save, visit } from '../../testing/runs.spec-helpers';
import { VisitRepository } from '../../history/visits/visit.repository';
import { seededBoot } from '../runs-boot.spec-helpers';
import { RunQueriesService } from './run-queries.service';

const ATTEMPT = 'attempt-1';

function agent(runId: number, extra: Record<string, unknown>): StepEventDraft {
  return {
    payloadVersion: 1,
    eventId: `event-${Math.random()}`,
    runId,
    attemptId: ATTEMPT,
    step: 'implement',
    occurredAt: '2026-01-01T00:00:00.000Z',
    parentSpanId: null,
    ...extra,
  } as StepEventDraft;
}

const message = (runId: number, text: string) => agent(runId, { kind: 'agent.message', text, chars: text.length });
const tool = (runId: number) =>
  agent(runId, {
    kind: 'agent.tool',
    tool: 'Bash',
    target: 'ls',
    status: 'ok',
    durationMs: 1,
    resultLine: 'a',
  });

async function boot() {
  const root = await mkdtemp(join(tmpdir(), 'swarmloop-raw-log-'));
  const app = await seededBoot(root);
  const run = await save(app.get(RunRepository), 'proj-9', 'implement', 'running');
  const runs = app.get<Repository<RunEntity>>(getRepositoryToken(RunEntity));
  await runs.update({ id: run.id }, { activeAttempt: ATTEMPT });
  return {
    app,
    run,
    runs,
    queries: app.get(RunQueriesService),
    log: app.get(StepEventLog),
    done: async () => {
      await app.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}

describe('raw log from stored events', () => {
  it('gives the newest page first, pages back with before, and masks outputs only here', async () => {
    const { run, queries, log, done } = await boot();
    try {
      await log.append(
        [message(run.id, 'm1'), tool(run.id), message(run.id, 'm3'), message(run.id, 'm4')],
        [{ index: 1, text: 'Authorization: Bearer abc.def' }],
      );
      const newest = await queries.rawLog('proj-9', 'implement', null, { limit: '2' });
      expect(newest.events.map((entry) => entry.event.seq)).toEqual([3, 4]);
      expect(newest.before).toBe(3);
      const earlier = await queries.rawLog('proj-9', 'implement', ATTEMPT, {
        before: String(newest.before),
        limit: '2',
      });
      expect(earlier.events.map((entry) => [entry.event.seq, entry.output])).toEqual([
        [1, null],
        [2, 'Authorization: ***'],
      ]);
      expect(earlier.before).toBeNull();
      expect(JSON.stringify(await queries.stepEventPage('proj-9', {}))).not.toContain('Authorization');
    } finally {
      await done();
    }
  });

  it('gives only the events after a seq, with their outputs', async () => {
    const { run, queries, log, done } = await boot();
    try {
      await log.append([message(run.id, 'm1')]);
      await log.append([tool(run.id)], [{ index: 0, text: 'out' }]);
      const page = await queries.rawLog('proj-9', 'implement', null, { after: '1' });
      expect(page.events.map((entry) => [entry.event.seq, entry.output])).toEqual([[2, 'out']]);
    } finally {
      await done();
    }
  });

  it('refuses an unknown attempt and a bad paging, and gives an empty page to a step that has not run', async () => {
    const { queries, done } = await boot();
    try {
      await expect(queries.rawLog('proj-9', 'implement', 'nope')).rejects.toBeInstanceOf(NotFoundException);
      await expect(queries.rawLog('proj-9', 'implement', null, { before: 'x' })).rejects.toBeInstanceOf(
        BadRequestException,
      );
      for (const query of [{ after: '-1' }, { limit: 'many' }]) {
        await expect(queries.rawLog('proj-9', 'implement', null, query)).rejects.toBeInstanceOf(BadRequestException);
      }
      await expect(queries.rawLog('missing', 'implement', null)).rejects.toBeInstanceOf(NotFoundException);
      expect(await queries.rawLog('proj-9', 'plan', null)).toEqual({ events: [], before: null });
    } finally {
      await done();
    }
  });

  it('answers a run whose files were removed with an empty page, says so in both views and keeps the step’s figures', async () => {
    const { app, run, runs, queries, log, done } = await boot();
    try {
      // A visit's tokens and money are the sums of the calls it holds.
      const callId = await seedCall(app.get(AgentCallRepository), {
        runKey: 'proj-9',
        usd: 1.5,
        input: 120,
        output: 30,
      });
      await app.get(VisitRepository).finishVisit(run, {
        ...visit('implement', 'done'),
        durationMs: 4000,
        callIds: [callId],
      });
      const figures = async () =>
        (await queries.step('proj-9', 'implement')).visits
          .filter((stored) => stored.status === 'done')
          .map(({ durationMs, tokensIn, tokensOut, usd }) => ({
            durationMs,
            tokensIn,
            tokensOut,
            usd,
          }));
      const before = await figures();
      expect(before).toEqual([{ durationMs: 4000, tokensIn: 120, tokensOut: 30, usd: 1.5 }]);
      await log.append([message(run.id, 'm1'), tool(run.id)], [{ index: 1, text: 'out' }]);
      expect((await queries.step('proj-9', 'implement')).filesRemoved).toBe(false);
      expect((await queries.readHistory('proj-9')).filesRemoved).toBe(false);
      await runs.manager.query('DELETE FROM step_event_outputs');
      await runs.manager.query('DELETE FROM step_events');
      await runs.update({ id: run.id }, { filesRemovedAt: '2026-01-02T00:00:00.000Z' });
      expect(await queries.rawLog('proj-9', 'implement', null)).toEqual({ events: [], before: null });
      expect(await figures()).toEqual(before);
      expect((await queries.step('proj-9', 'implement')).filesRemoved).toBe(true);
      expect((await queries.readHistory('proj-9')).filesRemoved).toBe(true);
    } finally {
      await done();
    }
  });
});
