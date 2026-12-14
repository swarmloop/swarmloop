import 'reflect-metadata';
import { NotFoundException } from '@nestjs/common';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import type { TestingModule } from '@nestjs/testing';
import type { CallStart } from '../../../history/agent-calls/agent-call';
import { AgentCallTextRepository } from '../../../history/agent-calls/agent-call-text.repository';
import { AgentCallRepository } from '../../../history/agent-calls/agent-call.repository';
import { RunRepository } from '../../../history/runs/run.repository';
import { VisitRepository } from '../../../history/visits/visit.repository';
import { save, visit } from '../../../testing/runs.spec-helpers';
import { meterDatabase } from '../../sqlite-meter.spec-helpers';
import { seededBoot } from '../../runs-boot.spec-helpers';
import { RunQueriesService } from '../run-queries.service';
import { DataSource } from 'typeorm';

const AT = '2026-12-09T10:00:00.000Z';

interface Written {
  request: string;
  response: string;
  endKind?: 'done' | 'limit' | 'refused';
  usd?: number;
  start?: Partial<CallStart>;
}

/** Writes one finished call of the run as the recorder does, and returns its id. */
async function write(app: TestingModule, runKey: string, call: Written): Promise<number> {
  const calls = app.get(AgentCallRepository);
  const id = await calls.open({
    kind: 'call',
    startedAt: AT,
    resumed: false,
    runtime: 'claude',
    model: 'opus',
    runKey,
    step: 'implement',
    chatId: 'chat-1',
    requestText: call.request,
    ...call.start,
  });
  if (call.usd) {
    await calls.addRequest(id, {
      model: 'opus',
      input: 10,
      cacheRead: 0,
      cacheWrite: 0,
      output: 5,
      usd: call.usd,
      price: {},
    });
  }
  await calls.finish(id, {
    endKind: call.endKind ?? 'done',
    finishedAt: AT,
    durationMs: 10,
    responseText: call.response,
  });
  return id;
}

async function withRuns(body: (app: TestingModule, runs: RunQueriesService) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'swarmloop-call-texts-'));
  const app = await seededBoot(root);
  try {
    await body(app, app.get(RunQueriesService));
  } finally {
    await app.close();
  }
}

/** A run with one implement visit holding these calls, and the stored visit's id. */
async function runWith(app: TestingModule, key: string, callIds: number[]): Promise<number> {
  const run = await save(app.get(RunRepository), key, 'implement', 'waiting');
  const stat = await app.get(VisitRepository).finishVisit(run, { ...visit('implement', 'done'), callIds });
  return stat.id;
}

/** The launch the scenarios share: a first call with two follow-ups. */
async function followedLaunch(app: TestingModule, key: string): Promise<number[]> {
  const first = await write(app, key, { request: 'first prompt', response: 'first answer', usd: 1 });
  const second = await write(app, key, {
    request: 'follow-up prompt',
    response: 'second answer',
    usd: 0.5,
    start: { startReason: 'follow-up', previousId: first },
  });
  const third = await write(app, key, {
    request: 'last prompt',
    response: 'last answer',
    usd: 0.25,
    start: { startReason: 'follow-up', previousId: second },
  });
  return [first, second, third];
}

describe('call texts', () => {
  it('gives the first prompt and the last answer of a launch with two follow-ups', () =>
    withRuns(async (app, runs) => {
      const [first, second, third] = await followedLaunch(app, 'proj-1');
      await runWith(app, 'proj-1', [first, second, third]);

      expect(await runs.callTexts('proj-1', first)).toEqual({ request: 'first prompt', response: 'last answer' });
    }));

  it('gives a launch that moved to another runtime its own texts, apart from the limited launch before it', () =>
    withRuns(async (app, runs) => {
      const limited = await write(app, 'proj-1', { request: 'ask', response: '', endKind: 'limit' });
      const moved = await write(app, 'proj-1', {
        request: 'ask again',
        response: 'answer',
        start: { startReason: 'failover', previousId: limited },
      });
      await runWith(app, 'proj-1', [limited, moved]);

      expect(await runs.callTexts('proj-1', limited)).toEqual({ request: 'ask', response: '' });
      expect(await runs.callTexts('proj-1', moved)).toEqual({ request: 'ask again', response: 'answer' });
    }));

  it('says in plain words that the texts of a call were removed, and still finds the call', () =>
    withRuns(async (app, runs) => {
      const first = await write(app, 'proj-1', { request: 'ask', response: 'answer' });
      const stat = await runWith(app, 'proj-1', [first]);
      await app.get(AgentCallTextRepository).removeOfStats([stat]);

      expect(await runs.callTexts('proj-1', first)).toEqual({
        request: 'The text of this call was removed after the retention days.',
        response: 'The text of this call was removed after the retention days.',
      });
    }));

  it('does not find a follow-up, an unknown call or the call of another run', () =>
    withRuns(async (app, runs) => {
      const [first, second] = await followedLaunch(app, 'proj-1');
      await runWith(app, 'proj-1', [first, second]);
      const foreign = await write(app, 'proj-2', { request: 'other', response: 'other answer' });
      await runWith(app, 'proj-2', [foreign]);

      await expect(runs.callTexts('proj-1', second)).rejects.toBeInstanceOf(NotFoundException);
      await expect(runs.callTexts('proj-1', 9999)).rejects.toBeInstanceOf(NotFoundException);
      await expect(runs.callTexts('proj-1', foreign)).rejects.toBeInstanceOf(NotFoundException);
      await expect(runs.callTexts('missing', first)).rejects.toBeInstanceOf(NotFoundException);
    }));

  it('lists launches without texts, loads each one on request and keeps every sum off the texts', () =>
    withRuns(async (app, runs) => {
      const [first, second, third] = await followedLaunch(app, 'proj-1');
      const limited = await write(app, 'proj-1', { request: 'limited prompt', response: '', endKind: 'limit', usd: 2 });
      const moved = await write(app, 'proj-1', {
        request: 'moved prompt',
        response: 'moved answer',
        usd: 3,
        start: { startReason: 'failover', previousId: limited },
      });
      const refused = await write(app, 'proj-1', { request: 'refused prompt', response: '', endKind: 'refused' });
      const helper = await write(app, 'proj-1', {
        request: '',
        response: '',
        usd: 4,
        start: { kind: 'helper' },
      });
      const calls = [first, second, third, limited, moved, refused, helper];
      await runWith(app, 'proj-1', calls);

      const step = await runs.step('proj-1', 'implement');
      const history = await runs.readHistory('proj-1');

      const launches = [
        { id: first, model: 'opus', durationMs: 30 },
        { id: limited, model: 'opus', durationMs: 10 },
        { id: moved, model: 'opus', durationMs: 10 },
        { id: refused, model: 'opus', durationMs: 10 },
      ];
      expect(step.visits[0]?.exchanges).toEqual(launches);
      expect(history.exchanges.map(({ stepStatId: _stat, ...launch }) => launch)).toEqual(launches);
      for (const text of ['first prompt', 'last answer', 'moved prompt', 'refused prompt']) {
        expect(JSON.stringify(step)).not.toContain(text);
        expect(JSON.stringify(history)).not.toContain(text);
      }
      expect(await runs.callTexts('proj-1', first)).toEqual({ request: 'first prompt', response: 'last answer' });
      expect(await runs.callTexts('proj-1', moved)).toEqual({ request: 'moved prompt', response: 'moved answer' });
      expect(await runs.callTexts('proj-1', refused)).toEqual({ request: 'refused prompt', response: '' });

      const meter = meterDatabase(app.get(DataSource));
      const spend = await meter.measure(async () => {
        const log = app.get(AgentCallRepository);
        return { run: await log.spendOfRun('proj-1'), runs: await log.spendOfRuns(['proj-1']) };
      });
      expect(spend.result).toEqual({ run: 10.75, runs: new Map([['proj-1', 10.75]]) });
      expect(spend.sources.join(' ')).not.toContain('agent_exchange_texts');
      expect(spend.strings).not.toContain('first prompt');

      const removing = app.get(RunRepository);
      const run = (await removing.findRun('proj-1'))!;
      await removing.remove(run);
      const texts = await app.get(DataSource).query<{ id: number }[]>('SELECT id FROM agent_exchange_texts');
      expect(texts).toEqual([]);
    }));
});
