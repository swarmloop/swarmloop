import 'reflect-metadata';
import { join } from 'path';
import { DataSource } from 'typeorm';
import type { AgentRunInput } from '../agent/run/runner';
import { AgentCallRepository } from '../history/agent-calls/agent-call.repository';
import { seedCall } from '../history/agent-calls/agent-call.spec-helpers';
import { DocumentRepository } from '../history/documents/document.repository';
import { RunRepository } from '../history/runs/run.repository';
import { VisitRepository } from '../history/visits/visit.repository';
import { createFlowHarness } from './flow-harness';
import { BlockAgentRunner } from './result-answer';
import { figuresOf } from './run-figures.spec-helpers';
import { remember } from './runs.spec-helpers';
import { expectGolden } from './step-trace.spec-helpers';

const RECORDED = join(__dirname, 'recorded');
const KEY = 'PROJ-472';
const LAUNCH_MS = 30_000;
const MB = 1024 * 1024;

/** Agents that take 30 s of fake time, use some CPU and memory, and are billed for it. */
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

describe('the figures of one run that ends done', () => {
  it('shows the same Overview, Stats and run figures as recorded', async () => {
    let advance = (_ms: number): void => undefined;
    // The server samples its own memory for the steps it runs itself; a fixed value keeps the recording the same on every machine.
    jest.spyOn(process, 'memoryUsage').mockReturnValue({ rss: 256 * MB } as NodeJS.MemoryUsage);
    const flow = await createFlowHarness(KEY, { blocks: new MeteredAgents((ms) => advance(ms)) });
    advance = (ms) => flow.app.clock.advance(ms);
    try {
      const runs = flow.app.app.get(RunRepository);
      const run = await remember(runs, flow.app.app.get(DocumentRepository), KEY, 'research', 'waiting');
      await flow.person('resume');
      expect((await runs.findRun(KEY))?.status).toBe('done');

      // A checks visit with its own samples and calls of the code host, and the model calls of the implement visit.
      const visits = flow.app.app.get(VisitRepository);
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
      await visits.finishVisit(run, {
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

      expectGolden('run-figures', await figuresOf(flow.app, KEY), RECORDED);
    } finally {
      jest.restoreAllMocks();
      await flow.close();
    }
  });
});
