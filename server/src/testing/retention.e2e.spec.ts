import 'reflect-metadata';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { DataSource } from 'typeorm';
import type { AgentRunInput } from '../agent/run/runner';
import { ERROR_CODES } from '../contract/reasons/error-codes';
import { runFolder } from '../core/files/run-folder';
import { AgentCallRepository } from '../history/agent-calls/agent-call.repository';
import { seedCall } from '../history/agent-calls/agent-call.spec-helpers';
import { RetentionSetting } from '../history/accounts/retention-setting';
import { DocumentRepository } from '../history/documents/document.repository';
import type { RunEntity } from '../history/entities';
import { RunRepository } from '../history/runs/run.repository';
import { VisitRepository } from '../history/visits/visit.repository';
import { DiskGuard } from '../pipeline/housekeeping/disk-guard';
import { Housekeeping } from '../pipeline/housekeeping/housekeeping';
import { createFlowHarness } from './flow-harness';
import { BlockAgentRunner } from './result-answer';
import { figuresOf } from './run-figures.spec-helpers';
import { remember } from './runs.spec-helpers';
import { expectGolden } from './step-trace.spec-helpers';

type FlowHarness = Awaited<ReturnType<typeof createFlowHarness>>;

const RECORDED = join(__dirname, 'recorded');
const KEY = 'PROJ-472';
const DAY_MS = 86_400_000;
const LAUNCH_MS = 30_000;
const MB = 1024 * 1024;

/** The agents of the recorded run figures: 30 s of fake time, some CPU and memory, billed for it. */
class MeteredAgents extends BlockAgentRunner {
  constructor(private readonly advance: (ms: number) => void) {
    super();
  }

  override async run(input: Parameters<BlockAgentRunner['run']>[0] & Partial<AgentRunInput>) {
    this.advance(LAUNCH_MS);
    const result = await super.run(input);
    const at = new Date(Date.UTC(2026, 0, 1, 0, 0, 5)).toISOString();
    return {
      ...result,
      usd: 0.5,
      durationMs: LAUNCH_MS,
      samples: [
        { sampledAt: at, cpuPercent: 20, rssBytes: 100 * MB, source: 'agent' },
        { sampledAt: at, cpuPercent: 60, rssBytes: 300 * MB, source: 'agent' },
      ],
    };
  }
}

/** The run of `run-figures.e2e.spec.ts`, finished: the same visits, calls and samples, so its figures are the recorded ones. */
async function finishedRun(flow: FlowHarness): Promise<void> {
  const runs = flow.app.app.get(RunRepository);
  const run = await remember(runs, flow.app.app.get(DocumentRepository), KEY, 'research', 'waiting');
  await flow.person('resume');
  expect((await runs.findRun(KEY))?.status).toBe('done');
  const at = new Date(flow.app.clock.now()).toISOString();
  const calls = flow.app.app.get(AgentCallRepository);
  const checkCall = await seedCall(calls, {
    runKey: KEY,
    step: 'checks',
    usd: 1.25,
    input: 1000,
    cacheRead: 4000,
    cacheWrite: 500,
    output: 250,
  });
  await flow.app.app.get(VisitRepository).finishVisit(run, {
    step: 'checks',
    model: null,
    mode: null,
    startedAt: at,
    finishedAt: at,
    durationMs: 12_000,
    status: 'ok',
    exitCode: 0,
    killReason: null,
    tokensIn: 0,
    tokensOut: 0,
    usd: 0,
    samples: [{ sampledAt: at, cpuPercent: 80, rssBytes: 500 * MB, source: '0' }],
    httpCalls: [
      {
        provider: 'gitlab',
        method: 'GET',
        url: 'https://gitlab.example/api/v4/projects',
        statusCode: 200,
        durationMs: 40,
        error: null,
      },
      {
        provider: 'gitlab',
        method: 'POST',
        url: 'https://gitlab.example/api/v4/pipelines',
        statusCode: 500,
        durationMs: 90,
        error: 'server error',
      },
    ],
    document: null,
    resumed: false,
    callIds: [checkCall],
  });
  // The visit and its call come after the run is done: its figures are worked out again, not read from those stored at done.
  await flow.app.app.get(DataSource).query(`UPDATE runs SET final_figures = NULL WHERE key = $1`, [KEY]);
}

/** The part of the figures this spec reads: the history's resource samples and HTTP calls. */
interface Figures {
  history: { samples: number; calls: number };
}

async function rows(flow: FlowHarness, table: string): Promise<number> {
  const found: Array<{ n: number }> = await flow.app.app.get(DataSource).query(`SELECT COUNT(*) AS n FROM ${table}`);
  return found[0].n;
}

/**
 * The daily pass of the running server, `days` of fake time after now: the interval fires, and the pass is over when it
 * has stored its time in the marker. Gives that time. The clock goes back after it, because the Overview is read
 * relative to the clock and the recorded figures are those of the day the run ended.
 */
async function dailyPass(flow: FlowHarness, days: number): Promise<string> {
  const app = flow.app;
  app.clock.advance(days * DAY_MS);
  const passed = app.clock.iso();
  const marker = join(app.root, 'data', 'retention-catch-up');
  const housekeeping = app.app.get(Housekeeping);
  jest.useFakeTimers({
    doNotFake: [
      'Date',
      'hrtime',
      'nextTick',
      'performance',
      'queueMicrotask',
      'setImmediate',
      'clearImmediate',
      'setTimeout',
      'clearTimeout',
    ],
  });
  try {
    housekeeping.schedule();
    jest.advanceTimersByTime(DAY_MS);
    while (!existsSync(marker) || readFileSync(marker, 'utf8').trim() !== passed) {
      await new Promise<void>((turn) => setImmediate(turn));
    }
  } finally {
    await housekeeping.onModuleDestroy();
    jest.useRealTimers();
    app.clock.advance(-days * DAY_MS);
  }
  return passed;
}

describe('retention of a finished run', () => {
  it('cleans a run past the setting by the daily pass and keeps its figures; never keeps everything, also on a low disk', async () => {
    let advance = (_ms: number): void => undefined;
    jest.spyOn(process, 'memoryUsage').mockReturnValue({ rss: 256 * MB } as NodeJS.MemoryUsage);
    const flow = await createFlowHarness(KEY, { blocks: new MeteredAgents((ms) => advance(ms)) });
    advance = (ms) => flow.app.clock.advance(ms);
    try {
      await finishedRun(flow);
      const folder = runFolder(flow.app.root, KEY);
      mkdirSync(join(folder, 'logs'), { recursive: true });
      writeFileSync(join(folder, 'logs', 'checks-a-command-0-log.txt'), 'out\n');
      const runs = flow.app.app.get(RunRepository);
      const recorded = (await figuresOf(flow.app, KEY)) as Figures;
      expectGolden('run-figures', recorded, RECORDED);
      const heavy = ['step_events', 'resource_samples', 'http_calls', 'agent_exchange_texts'];
      const counts = async () => Promise.all(heavy.map((table) => rows(flow, table)));
      const kept = await counts();
      expect(kept.every((count) => count > 0)).toBe(true);

      // With never, a run far past any setting keeps its folder and rows, also when the disk is low.
      await flow.app.app.get(RetentionSetting).set(null);
      await dailyPass(flow, 40);
      flow.app.app.get(DiskGuard).useFreeBytes(() => Promise.resolve(0));
      const other = { key: 'OTHER-1' } as RunEntity;
      await expect(flow.app.app.get(DiskGuard).check(other, 'implement')).rejects.toMatchObject({
        code: ERROR_CODES.DISK_LOW,
      });
      expect(existsSync(folder)).toBe(true);
      expect((await runs.findRun(KEY))?.filesRemovedAt).toBeNull();
      expect(await counts()).toEqual(kept);

      // With the stored days, the same pass removes the run's folder and heavy rows and keeps every figure.
      flow.app.app.get(DiskGuard).useFreeBytes(() => Promise.resolve(1024 ** 4));
      await flow.app.app.get(RetentionSetting).set(7);
      const passed = await dailyPass(flow, 41);
      expect(existsSync(folder)).toBe(false);
      expect((await runs.findRun(KEY))?.filesRemovedAt).toBe(passed);
      expect(await counts()).toEqual([0, 0, 0, 0]);
      // The resource chart and the HTTP call log are the two things the pass removes from the history; every other figure is as recorded.
      const after = (await figuresOf(flow.app, KEY)) as Figures;
      expect(after.history).toMatchObject({ samples: 0, calls: 0 });
      expectGolden(
        'run-figures',
        { ...after, history: { ...after.history, samples: recorded.history.samples, calls: recorded.history.calls } },
        RECORDED,
      );
    } finally {
      jest.restoreAllMocks();
      await flow.close();
    }
  });
});
