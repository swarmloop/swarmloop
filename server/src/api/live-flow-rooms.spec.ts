import 'reflect-metadata';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { DataSource } from 'typeorm';
import { Clock } from '../core/clock';
import { PhaseTimes } from '../core/output/phase-times';
import { AgentCallRepository } from '../history/agent-calls/agent-call.repository';
import { seedCall } from '../history/agent-calls/agent-call.spec-helpers';
import { DocumentRepository } from '../history/documents/document.repository';
import { writeRunState } from '../history/run-state';
import { RunRepository } from '../history/runs/run.repository';
import { storeRun } from '../testing/store-run.spec-helpers';
import { seededBoot } from './runs-boot.spec-helpers';
import { meterDatabase } from './database-meter.spec-helpers';
import { RunListRows } from './run-queries/run-list/rows';
import { NotFoundException } from '@nestjs/common';
import type { FlowView } from '../contract/api';
import { LiveFlowRooms } from './live-flow-rooms';
import type { BuiltFlowParts } from './run-queries/flow-page';
import type { FlowPartName } from './run-queries/flow-parts';
import { RunQueriesService } from './run-queries/run-queries.service';
import { sectionOf } from './run-queries/tasks';
import { PLAN_NOTE, SEQUENCE_STEPS, seedTaskSequence } from './run-queries/task-sequence.spec-helpers';
import { applyFlowPart } from '../contract/views/live-parts';
import type { LiveFlow } from '../contract/views/live';

type Told = Array<[string, string, unknown]>;

function setup(
  pages: Record<string, unknown>,
  watched: string[] = [],
  built: BuiltFlowParts = { keys: [], values: {}, notes: null },
  /** A page read ends only when this resolves; it gives the page the run had when the read started. */
  hold: Promise<void> = Promise.resolve(),
) {
  const told: Told = [];
  const asked: Array<[string, FlowPartName[]]> = [];
  const reads: string[] = [];
  const rooms = new Map(watched.map((name) => [name, new Set(['socket'])]));
  const server = {
    sockets: { adapter: { rooms } },
    to: (name: string) => ({ emit: (event: string, view: unknown) => told.push([name, event, view]) }),
  };
  const runs = {
    flowWithNotes: async (key: string) => {
      if (!(key in pages)) {
        throw new NotFoundException();
      }
      reads.push(key);
      const page = pages[key];
      await hold;
      return { view: page, notes: new Map() };
    },
    flowParts: async (key: string, parts: ReadonlySet<FlowPartName>) => {
      asked.push([key, [...parts]]);
      return built;
    },
  };
  const flows = new LiveFlowRooms(runs as unknown as RunQueriesService, () => server as never);
  const joiner: Told = [];
  const client = {
    emit: (event: string, view: unknown) => joiner.push(['joiner', event, view]),
    to: (name: string) => ({ emit: (event: string, view: unknown) => told.push([name, event, view]) }),
  } as never;
  return { flows, told, joiner, client, rooms, asked, reads };
}

const view = (name: string) => ({ key: 'run-1', name }) as unknown as FlowView;

describe('LiveFlowRooms', () => {
  it('sends the whole page to a room that has none and records it', () => {
    const { flows, told } = setup({});
    flows.send('run-1', view('a'));
    expect(told).toEqual([['run:run-1', 'flow', { key: 'run-1', view: view('a') }]]);
    expect(flows.has('run-1')).toBe(true);
  });

  it('sends only the changed top-level keys and the removed ones, and nothing for a page that equals the last', () => {
    const { flows, told } = setup({});
    const page = (fields: Record<string, unknown>) => ({ key: 'run-1', ...fields }) as unknown as FlowView;
    flows.send('run-1', page({ status: 'running', metrics: { tokens: 1 }, gone: 1 }));
    flows.send('run-1', page({ status: 'running', metrics: { tokens: 1 }, gone: 1 }));
    flows.send('run-1', page({ status: 'running', metrics: { tokens: 2 }, added: 1 }));
    expect(told.map(([, , sent]) => sent)).toEqual([
      { key: 'run-1', view: page({ status: 'running', metrics: { tokens: 1 }, gone: 1 }) },
      { key: 'run-1', changed: { metrics: { tokens: 2 }, added: 1 }, removed: ['gone'] },
    ]);
  });

  it('gives the joiner the whole page and the rest of the room only what changed', async () => {
    const { flows, told, joiner, client } = setup({ 'run-1': view('b') });
    flows.send('run-1', view('a'));
    told.length = 0;
    expect(await flows.watch(client, 'run-1')).toBe(true);
    expect(told).toEqual([['run:run-1', 'flow', { key: 'run-1', changed: { name: 'b' }, removed: [] }]]);
    expect(joiner).toEqual([['joiner', 'flow', { key: 'run-1', view: view('b') }]]);
  });

  it('gives the joiner alone the whole page when the room has it', async () => {
    const { flows, told, joiner, client } = setup({ 'run-1': view('a') });
    flows.send('run-1', view('a'));
    told.length = 0;
    await flows.watch(client, 'run-1');
    expect(told).toEqual([]);
    expect(joiner).toEqual([['joiner', 'flow', { key: 'run-1', view: view('a') }]]);
  });

  it('sends nothing for a run that is gone', async () => {
    const { flows, told, joiner, client } = setup({});
    expect(await flows.watch(client, 'run-1')).toBe(false);
    await flows.publish('run-1', []);
    expect(told).toEqual([]);
    expect(joiner).toEqual([]);
  });

  it('forgets a room that no socket is in, so its next page is sent again', () => {
    const { flows, told, rooms } = setup({}, ['run:run-1']);
    flows.send('run-1', view('a'));
    rooms.clear();
    flows.prune();
    expect(flows.has('run-1')).toBe(false);
    flows.send('run-1', view('a'));
    expect(told).toHaveLength(2);
    expect(told[1][2]).toEqual({ key: 'run-1', view: view('a') });
  });

  it('keeps the record of a room that still has a socket', () => {
    const { flows, told } = setup({}, ['run:run-1']);
    flows.send('run-1', view('a'));
    flows.prune();
    flows.send('run-1', view('a'));
    expect(told).toHaveLength(1);
  });

  describe('publish', () => {
    const page = { key: 'run-1', name: 'a', metrics: { tokens: 1 }, sentence: 'one' } as unknown as FlowView;

    it('gives a room with no page the whole page', async () => {
      const { flows, told, asked } = setup({ 'run-1': page });
      await flows.publish('run-1', [{ kind: 'loop', key: 'run-1' }]);
      expect(asked).toEqual([]);
      expect(told).toEqual([['run:run-1', 'flow', { key: 'run-1', view: page }]]);
    });

    it('builds only the parts the changes touch and sends only the keys that differ', async () => {
      const built = {
        keys: ['metrics' as const],
        values: { metrics: { tokens: 2 } },
        notes: null,
      } as unknown as BuiltFlowParts;
      const { flows, told, asked } = setup({}, [], built);
      flows.send('run-1', page);
      told.length = 0;
      await flows.publish('run-1', [{ kind: 'agent', key: 'run-1', step: 'implement' }]);
      expect(asked).toEqual([['run-1', ['tasks', 'metrics', 'phases', 'launches', 'files']]]);
      expect(told).toEqual([['run:run-1', 'flow', { key: 'run-1', changed: { metrics: { tokens: 2 } }, removed: [] }]]);
    });

    it('sends the metrics of a run for the change of its spend, which is how a spend reaches its room', async () => {
      const built = {
        keys: ['metrics' as const],
        values: { metrics: { tokens: 2, usd: 0.5 } },
        notes: null,
      } as unknown as BuiltFlowParts;
      const { flows, told, asked } = setup({}, [], built);
      flows.send('run-1', page);
      told.length = 0;
      await flows.publish('run-1', [{ kind: 'run', key: 'run-1', columns: ['spentUsd'] }]);
      expect(asked[0][1]).toContain('metrics');
      expect(asked[0][1]).not.toContain('phases');
      expect(asked[0][1]).not.toContain('files');
      expect(asked[0][1]).not.toContain('state');
      expect(told).toEqual([
        ['run:run-1', 'flow', { key: 'run-1', changed: { metrics: { tokens: 2, usd: 0.5 } }, removed: [] }],
      ]);
    });

    it('drops a key a rebuilt part no longer has', async () => {
      const built = {
        keys: ['sentence' as const, 'reason' as const],
        values: {},
        notes: null,
      } as unknown as BuiltFlowParts;
      const { flows, told } = setup({}, [], built);
      flows.send('run-1', page);
      told.length = 0;
      await flows.publish('run-1', [{ kind: 'document', key: 'run-1', document: 'spend' }]);
      expect(told).toEqual([['run:run-1', 'flow', { key: 'run-1', changed: {}, removed: ['sentence'] }]]);
    });

    it('builds and sends nothing for a change the page does not show', async () => {
      const { flows, told, asked } = setup({}, []);
      flows.send('run-1', page);
      told.length = 0;
      await flows.publish('run-1', [{ kind: 'document', key: 'run-1', document: 'implement_log' }]);
      expect(asked).toEqual([]);
      expect(told).toEqual([]);
    });

    it('never sends a page older than one a publish sent while a watch read ran', async () => {
      const built = {
        keys: ['metrics' as const],
        values: { metrics: { tokens: 2 } },
        notes: null,
      } as unknown as BuiltFlowParts;
      let release: () => void = () => undefined;
      const held = new Promise<void>((resolve) => (release = resolve));
      const { flows, told, joiner, client } = setup({ 'run-1': page }, [], built, held);
      flows.send('run-1', page);
      const watching = flows.watch(client, 'run-1');
      const publishing = flows.publish('run-1', [{ kind: 'agent', key: 'run-1', step: 'implement' }]);
      release();
      await Promise.all([watching, publishing]);
      let shown: FlowView | null = null;
      for (const [, , sent] of told) {
        shown = applyFlowPart(shown, sent as LiveFlow);
      }
      expect(shown).toEqual({ ...page, metrics: { tokens: 2 } });
      expect(joiner).toEqual([['joiner', 'flow', { key: 'run-1', view: { ...page, metrics: { tokens: 2 } } }]]);
    });

    it('reads the page of watches of one run at once, so they share one build', async () => {
      let release: () => void = () => undefined;
      const held = new Promise<void>((resolve) => (release = resolve));
      const { flows, client, reads } = setup({ 'run-1': page }, [], undefined, held);
      const watching = [flows.watch(client, 'run-1'), flows.watch(client, 'run-1')];
      expect(reads).toEqual(['run-1', 'run-1']);
      release();
      expect(await Promise.all(watching)).toEqual([true, true]);
    });

    it('sends nothing when the rebuilt parts equal the page', async () => {
      const built = {
        keys: ['metrics' as const],
        values: { metrics: { tokens: 1 } },
        notes: null,
      } as unknown as BuiltFlowParts;
      const { flows, told } = setup({}, [], built);
      flows.send('run-1', page);
      told.length = 0;
      await flows.publish('run-1', [{ kind: 'visit', key: 'run-1', step: 'implement' }]);
      expect(told).toEqual([]);
    });
  });
});

describe('the task section of a watched epic', () => {
  it('reads none of the epic documents for a step change of a subtask, sends only the task section when its line changed, and nothing when it did not', async () => {
    const app = await seededBoot(await mkdtemp(join(tmpdir(), 'swarmloop-rooms-epic-')));
    try {
      const runs = app.get(RunRepository);
      const documents = app.get(DocumentRepository);
      const epic = await runs.begin('proj-r1', 'implement');
      await storeRun(runs, epic);
      await documents.putDocument(
        epic,
        'requirements',
        JSON.stringify({ prompt: 'x', plan: { items: ['x'], decision: 'approve' } }),
      );
      const task = { id: 'a', title: 'a', description: '', depends: [], files: [], proof: '', status: 'running' };
      await documents.putDocument(epic, 'subtasks', JSON.stringify([task]));
      for (const n of [1, 2, 3]) {
        await documents.putDocument(epic, 'implement_log', `other document ${n}`);
      }
      const child = await runs.openSubtask('proj-r1-a', epic.id, 'a');
      writeRunState(child, { status: 'running', currentStep: 'implement' });
      await storeRun(runs, child);
      await seedCall(app.get(AgentCallRepository), { runKey: child.key, usd: 1 });

      const told: Array<[string, unknown]> = [];
      const server = {
        sockets: { adapter: { rooms: new Map([['run:proj-r1', new Set(['socket'])]]) } },
        to: () => ({ emit: (_event: string, sent: unknown) => told.push(['flow', sent]) }),
      };
      const flows = new LiveFlowRooms(app.get(RunQueriesService), () => server as never);
      const list = app.get(RunListRows);
      await list.read();
      await flows.watch({ emit: jest.fn(), to: () => ({ emit: jest.fn() }) } as never, 'proj-r1');
      const figures = { tokens: 0, usd: 0, cpuPeak: 0, memPeak: 0 };
      const watched = (await app.get(RunQueriesService).flow('proj-r1')).metrics;
      Object.assign(figures, {
        tokens: watched.tokens,
        usd: watched.usd,
        cpuPeak: watched.cpuPeak,
        memPeak: watched.memPeak,
      });

      writeRunState(child, { status: 'running', currentStep: 'code-review' });
      await storeRun(runs, child);
      const change = { kind: 'run' as const, key: child.key, columns: ['currentStep'] };
      const { rows } = await list.update([change], new PhaseTimes(app.get(Clock)));
      const meter = meterDatabase(app.get(DataSource));
      const first = await meter.measure(() => flows.publishTasks('proj-r1', figures, 0, [change], rows));
      expect(first.sources.filter((source) => /documents/.test(source))).toEqual([]);
      expect(first.strings.filter((text) => text.startsWith('other document'))).toEqual([]);
      expect(told).toHaveLength(1);
      const sent = told[0][1] as { changed: Record<string, unknown> };
      expect(Object.keys(sent.changed).every((name) => ['tasks', 'eta', 'epic'].includes(name))).toBe(true);
      expect(sent.changed).toHaveProperty('tasks');

      told.length = 0;
      const again = await meter.measure(() => flows.publishTasks('proj-r1', figures, 0, [change], rows));
      expect(again.sources.filter((source) => /documents/.test(source))).toEqual([]);
      expect(told).toEqual([]);
    } finally {
      await app.close();
    }
  });

  it('sends parts that keep the page equal to a whole build at each step, and restores the plan note when a live wait ends', async () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 0, 2));
    const app = await seededBoot(await mkdtemp(join(tmpdir(), 'swarmloop-rooms-sequence-')));
    try {
      const sequence = await seedTaskSequence(app, 'proj-r2');
      const queries = app.get(RunQueriesService);
      let page: FlowView | null = null;
      const server = {
        sockets: { adapter: { rooms: new Map([['run:proj-r2', new Set(['socket'])]]) } },
        to: () => ({ emit: (_event: string, sent: LiveFlow) => (page = applyFlowPart(page, sent)) }),
      };
      const flows = new LiveFlowRooms(queries, () => server as never);
      const list = app.get(RunListRows);
      await list.read();
      await flows.watch(
        {
          emit: (_event: string, sent: LiveFlow) => (page = applyFlowPart(page, sent)),
          to: () => ({ emit: jest.fn() }),
        } as never,
        'proj-r2',
      );
      const notes: Array<string | undefined> = [];
      for (const step of SEQUENCE_STEPS) {
        const change = await sequence.move(step);
        const { rows } = await list.update([change], new PhaseTimes(app.get(Clock)));
        const meter = meterDatabase(app.get(DataSource));
        const whole = await queries.flow('proj-r2');
        const { metrics } = whole;
        const { sources } = await meter.measure(() =>
          flows.publishTasks('proj-r2', metrics, whole.epic?.workedMs ?? 0, [change], rows),
        );
        expect(sources.filter((source) => /documents/.test(source))).toEqual([]);
        expect(sectionOf(page as unknown as FlowView)).toEqual(sectionOf(whole));
        notes.push((page as unknown as FlowView).tasks?.find((line) => line.id === 'b')?.note);
      }
      expect(notes).toEqual([
        'b waits for the code host',
        'b waits for the code host',
        'b waits for the agent limit',
        PLAN_NOTE,
      ]);
    } finally {
      now.mockRestore();
      await app.close();
    }
  });
});

describe('the page a watched run is sent', () => {
  it('carries no conversation, of the brief only whether it is planned, and no decisions, first and after a change', async () => {
    const app = await seededBoot(await mkdtemp(join(tmpdir(), 'swarmloop-rooms-trim-')));
    try {
      const runs = app.get(RunRepository);
      const documents = app.get(DocumentRepository);
      const epic = await runs.begin('proj-r3', 'implement');
      await storeRun(runs, epic);
      await documents.putDocument(
        epic,
        'requirements',
        JSON.stringify({ prompt: 'x', plan: { items: ['x'], decision: 'approve' } }),
      );
      const task = { id: 'a', title: 'a', description: '', depends: [], files: [], proof: '', status: 'running' };
      await documents.putDocument(epic, 'subtasks', JSON.stringify([task]));
      await documents.putDocument(epic, 'contract', 'decisions:\n- subtask a: store UTC\n');
      await documents.putDocument(epic, 'plan_chat', JSON.stringify({ entries: [], revisions: [] }));

      const first: LiveFlow[] = [];
      const room: LiveFlow[] = [];
      const server = {
        sockets: { adapter: { rooms: new Map([['run:proj-r3', new Set(['socket'])]]) } },
        to: () => ({ emit: (_event: string, sent: LiveFlow) => room.push(sent) }),
      };
      const flows = new LiveFlowRooms(app.get(RunQueriesService), () => server as never);
      await flows.watch(
        { emit: (_event: string, sent: LiveFlow) => first.push(sent), to: () => ({ emit: jest.fn() }) } as never,
        'proj-r3',
      );
      await documents.putDocument(epic, 'subtasks', JSON.stringify([{ ...task, title: 'b', status: 'green' }]));
      await flows.publish('proj-r3', [{ kind: 'document', key: 'proj-r3', document: 'subtasks' }]);

      const page = first[0] as { view: FlowView };
      expect(page.view).not.toHaveProperty('conversation');
      expect(page.view).not.toHaveProperty('decisions');
      expect(page.view.brief).toEqual({ planned: false });
      expect(page.view.tasks).toHaveLength(1);
      expect(room).toHaveLength(1);
      const changed = (room[0] as { changed: Record<string, unknown> }).changed;
      expect(changed).toHaveProperty('tasks');
      expect(changed).not.toHaveProperty('decisions');
      expect(changed).not.toHaveProperty('conversation');
    } finally {
      await app.close();
    }
  });
});
