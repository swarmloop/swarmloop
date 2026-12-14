import type { FlowView, HistoryView, StepView, VisitView } from '../contract/api';
import { StatsController } from '../api/stats/stats.controller';
import { Clock } from '../core/clock';
import { RunRepository } from '../history/runs/run.repository';
import { StatsRepository } from '../history/stats/stats.repository';
import type { TestApp } from './test-app';

async function read<T>(app: TestApp, path: string): Promise<T> {
  const response = await fetch(`${app.url}${path}`, { headers: app.auth });
  return (await response.json()) as T;
}

/** What a visit shows of its time, tokens, money and resource use. */
function visitFigures(visit: VisitView): Record<string, unknown> {
  const { attempt, status, durationMs, tokensIn, tokensOut, usd, cpuAvg, cpuPeak, memAvg, memPeak } = visit;
  const calls = visit.exchanges.length;
  return { attempt, status, durationMs, tokensIn, tokensOut, usd, cpuAvg, cpuPeak, memAvg, memPeak, calls };
}

/**
 * Every figure a person reads of a run: the Overview, the Stats page, the run's totals, and for each step its visits
 * (their count and their time, tokens, money and CPU and memory use) and the stored history's totals. All come
 * through HTTP except Stats, whose controller the test app does not mount: its own `report` answers.
 */
export async function figuresOf(app: TestApp, key: string): Promise<unknown> {
  return timed(await collect(app, key));
}

/** The same figures with each `durationMs` named `timeMs`: a recording masks every `durationMs`, which would hide the time. */
function timed(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(timed);
  if (node === null || typeof node !== 'object') return node;
  return Object.fromEntries(
    Object.entries(node).map(([name, value]) => [name === 'durationMs' ? 'timeMs' : name, timed(value)]),
  );
}

async function collect(app: TestApp, key: string): Promise<Record<string, unknown>> {
  const flow = await read<FlowView>(app, `/runs/${key}`);
  const names = [...new Set(flow.phases.flatMap((phase) => phase.steps.map((step) => step.name)))];
  const steps: Record<string, unknown> = {};
  for (const name of names) {
    const { visits } = await read<StepView>(app, `/runs/${key}/steps/${name}`);
    if (visits.length > 0) steps[name] = { visitCount: visits.length, visits: visits.map(visitFigures) };
  }
  const history = await read<HistoryView>(app, `/runs/${key}/history`);
  return {
    overview: await read(app, '/overview'),
    stats: await new StatsController(
      app.app.get(StatsRepository),
      app.app.get(RunRepository),
      app.app.get(Clock),
    ).report({ days: 30, tz: 0 }),
    run: { metrics: flow.metrics, steps },
    history: {
      stats: history.stats.map(({ step, attempt, model, durationMs, usd, tokensIn, tokensOut, cpuPeak, memPeak }) => ({
        step,
        attempt,
        model,
        durationMs,
        usd,
        tokensIn,
        tokensOut,
        cpuPeak,
        memPeak,
      })),
      samples: history.samples.length,
      calls: history.calls.length,
    },
  };
}
