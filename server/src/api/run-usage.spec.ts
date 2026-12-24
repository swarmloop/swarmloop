import 'reflect-metadata';
import { mkdtemp } from 'fs/promises';
import { DataSource } from 'typeorm';
import { tmpdir } from 'os';
import { join } from 'path';
import { storeRun } from '../testing/store-run.spec-helpers';
import { AgentCallRepository } from '../history/agent-calls/agent-call.repository';
import { seedCall, seedPingCall } from '../history/agent-calls/agent-call.spec-helpers';
import { DocumentRepository } from '../history/documents/document.repository';
import { VisitRepository } from '../history/visits/visit.repository';
import { RunRepository } from '../history/runs/run.repository';
import { LiveHub } from '../live/live.hub';
import { EventRepository } from '../history/documents/event.repository';
import { save, visit } from '../testing/runs.spec-helpers';
import { meterDatabase } from './database-meter.spec-helpers';
import { seededBoot } from './runs-boot.spec-helpers';
import { RunListRows } from './run-queries/run-list/rows';
import { RunQueriesService } from './run-queries/run-queries.service';
import { RunUsageReader } from './run-usage';

async function setup(prefix: string) {
  const app = await seededBoot(await mkdtemp(join(tmpdir(), prefix)));
  const runs = app.get(RunRepository);
  const hub = app.get(LiveHub);
  const reader = new RunUsageReader(runs, hub);
  return { app, runs, hub, reader, queries: app.get(RunQueriesService) };
}

describe('RunUsageReader', () => {
  it('gives the same tokens, cost and peaks as the run page, with the open spend of a working run', async () => {
    const { app, runs, hub, reader, queries } = await setup('swarmloop-usage-');
    try {
      const run = await save(runs, 'proj-u1', 'implement', 'running');
      const calls = app.get(AgentCallRepository);
      await seedCall(calls, { runKey: run.key, usd: 1.5, input: 60 });
      await seedPingCall(app.get(DataSource), calls, { runKey: run.key, usd: 0.25, cacheRead: 40, output: 20 });
      hub.log({
        key: 'proj-u1',
        step: 'implement',
        at: 0,
        text: '',
        samples: [{ at: '2026-01-01T00:00:00Z', cpu: 40, memory: 300, source: 'agent' }],
      });
      const { metrics } = await queries.flow('proj-u1');
      const [entry] = await reader.entries('proj-u1');
      expect(entry).toEqual({
        key: 'proj-u1',
        tokens: metrics.tokens,
        usd: metrics.usd,
        cpuPeak: metrics.cpuPeak,
        memPeak: metrics.memPeak,
        workedMs: 0,
      });
      expect(entry).toMatchObject({ tokens: 120, usd: 1.75, cpuPeak: 40, memPeak: 300 });
      const row = (await app.get(RunListRows).read()).view.runs.find((item) => item.key === 'proj-u1');
      expect(entry?.usd).toBe(row?.usd);
    } finally {
      await app.close();
    }
  });

  it("gives a run the time its subtasks' agents worked, and a subtask the parent entry", async () => {
    const { app, runs, reader, queries } = await setup('swarmloop-usage-epic-');
    try {
      const parent = await save(runs, 'proj-u2', 'implement', 'waiting');
      parent.epicAt = '2026-01-01T00:00:00.000Z';
      await storeRun(runs, parent);
      await app.get(DocumentRepository).putDocument(parent, 'subtasks', `${JSON.stringify([{ id: 'a' }])}\n`);
      const child = await runs.openSubtask('proj-u2-a', parent.id, 'a');
      await app.get(VisitRepository).finishVisit(child, {
        ...visit('implement', 'done'),
        durationMs: 90_000,
        callIds: [await seedCall(app.get(AgentCallRepository), { runKey: child.key, usd: 3 })],
      });

      const flow = await queries.flow('proj-u2');
      const [own] = await reader.entries('proj-u2');
      const worked = (await runs.findRun('proj-u2'))?.subtasksActiveMs;
      expect(worked).toBe(90_000);
      expect(own?.workedMs).toBe(worked);
      expect(flow.epic?.workedMs).toBe(worked);

      const [task, up] = await reader.entries('proj-u2-a');
      expect(task).toMatchObject({ key: 'proj-u2-a', usd: 3, workedMs: 0 });
      expect(up).toEqual(own);
    } finally {
      await app.close();
    }
  });

  it('reads only the run row and the parent row for one usage event', async () => {
    const { app, runs, hub, reader } = await setup('swarmloop-usage-meter-');
    try {
      const parent = await save(runs, 'proj-u3', 'implement', 'waiting');
      parent.epicAt = '2026-01-01T00:00:00.000Z';
      await storeRun(runs, parent);
      await seedCall(app.get(AgentCallRepository), { runKey: parent.key, usd: 2, input: 10 });
      await app.get(DocumentRepository).putDocument(parent, 'subtasks', `${JSON.stringify([{ id: 'a' }])}\n`);
      const child = await runs.openSubtask('proj-u3-a', parent.id, 'a');
      const call = await seedCall(app.get(AgentCallRepository), { runKey: child.key, usd: 3, input: 60 });
      await app.get(VisitRepository).finishVisit(child, {
        ...visit('implement', 'done'),
        callIds: [call],
        samples: [{ sampledAt: '2026-01-01T00:00:00.000Z', cpuPercent: 40, rssBytes: 900, source: 'agent' }],
      });
      const sibling = await runs.openSubtask('proj-u3-b', parent.id, 'b');
      sibling.prompt = 'sibling brief';
      await storeRun(runs, sibling);
      await app.get(EventRepository).recordLoop(child, 'review', 1, 'first');
      hub.log({
        key: child.key,
        step: 'implement',
        at: 0,
        text: '',
        samples: [{ at: '2026-01-01T00:00:00Z', cpu: 55, memory: 300, source: 'agent' }],
      });

      const measured = await meterDatabase(app.get(DataSource)).measure(() => reader.entries(child.key));

      const [task, up] = measured.result;
      expect(task).toMatchObject({ key: child.key, usd: 3, tokens: 60, cpuPeak: 55, memPeak: 900 });
      expect(up).toMatchObject({ key: parent.key, usd: 2 });
      const read = measured.sources.join(' ');
      for (const table of ['agent_exchanges', 'step_stats', 'loop_events']) {
        expect(read).not.toContain(table);
      }
      expect(measured.strings).not.toContain('sibling brief');
      // Only the two rows are read: no line of a subtask is.
      expect(measured.strings).not.toContain('proj-u3-b');
    } finally {
      await app.close();
    }
  });

  it('gives nothing for a missing run', async () => {
    const { app, reader } = await setup('swarmloop-usage-none-');
    try {
      await expect(reader.entries('missing')).resolves.toEqual([]);
    } finally {
      await app.close();
    }
  });
});
