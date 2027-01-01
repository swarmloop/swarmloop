import 'reflect-metadata';
import { storeRun } from '../../../testing/store-run.spec-helpers';
import { mkdtemp } from 'fs/promises';
import { DataSource } from 'typeorm';
import { PhaseTimes } from '../../../core/output/phase-times';
import { FakeClock } from '../../../core/fake-clock.spec-helpers';
import { meterDatabase } from '../../database-meter.spec-helpers';
import { tmpdir } from 'os';
import { join } from 'path';
import { Clock } from '../../../core/clock';
import { AgentCallRepository } from '../../../history/agent-calls/agent-call.repository';
import { seedCall } from '../../../history/agent-calls/agent-call.spec-helpers';
import { repositoryOpenRow } from '../../../history/repository.spec-helpers';
import { BacklogRepository } from '../../../history/backlog/backlog.repository';
import { DocumentRepository } from '../../../history/documents/document.repository';
import { RunRepository } from '../../../history/runs/run.repository';
import { VisitRepository } from '../../../history/visits/visit.repository';
import { backgroundWork } from '../../../core/runtime/background-work';
import { LiveHub } from '../../../live/live.hub';
import { LiveWatches } from '../../../live/watch-registry';
import type { LiveChange } from '../../../live/change';
import { CommandService } from '../../../pipeline/commands/command.service';
import { REASON } from '../../../contract/states/run-state';
import type { RunSummary } from '../../../contract/api';
import { SUBTASKS_KIND } from '../../../contract/steps/subtask';
import { etaAfter } from '../../../eta/run-eta';
import { RunEtaStore } from '../../../history/kept-figures/run-eta.store';
import { writeRunState } from '../../../history/run-state';
import { visit } from '../../../testing/runs.spec-helpers';
import { pageOf } from './page';
import { RunListRows } from './rows';
import { freshView, runOf, seedRuns, SEEDED } from './rows.spec-helpers';
import { seededBoot } from '../../runs-boot.spec-helpers';
import { runChanged } from '../../live.gateway.spec-helpers';

const NOW = '2026-11-12T10:00:00Z';

async function withApp(body: (app: Awaited<ReturnType<typeof seededBoot>>) => Promise<void>): Promise<void> {
  const app = await seededBoot(await mkdtemp(join(tmpdir(), 'swarmloop-run-list-rows-')));
  // The estimates move with the clock, and these specs compare lists read at different moments.
  const frozen = jest.spyOn(Date, 'now').mockReturnValue(Date.parse(NOW));
  try {
    await body(app);
  } finally {
    frozen.mockRestore();
    await app.close();
  }
}

const backlogFor = (name: string) => ({
  name,
  owner: 'ada',
  repositories: ['web'],
  mergeMode: 'green' as const,
  paused: false,
  createdAt: NOW,
});

const taskIn = (backlogId: number, milestoneId: number | null, runKey: string | null) => ({
  backlogId,
  milestoneId,
  slug: 'one',
  title: 'One',
  description: 'Do it',
  repositories: ['web'],
  covers: [],
  depends: [],
  files: [],
  proof: [],
  attachments: [],
  manual: false,
  fixesMain: null,
  tunesChecks: null,
  status: 'running' as const,
  runKey,
  note: '',
  runNow: false,
  mergeOk: false,
  merged: {},
  madeBy: 'person' as const,
  position: 1,
  createdAt: NOW,
});

/** Yields to the event loop until only the held command's owner is left, bounded as `untilRunningShown` is; its reads are not part of what a spec measures. */
async function untilOnlyHeldCommandLeft(): Promise<void> {
  for (let turn = 0; turn < 100_000; turn += 1) {
    if (backgroundWork.left().every((owner) => owner === 'CommandService')) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  throw new Error(
    `the background work did not settle around the held command; left: ${backgroundWork.left().join(', ')}`,
  );
}

/** The meter of the app's database, once the background work has settled: its reads are not part of what a spec measures. */
async function settledMeter(app: { get<T>(token: new (...args: never[]) => T): T }) {
  await backgroundWork.settled();
  return meterDatabase(app.get(DataSource));
}

const rowOf = (view: { runs: RunSummary[] }, key: string) => view.runs.find((row) => row.key === key);

/** Seeds the list with open runs, one of them with an estimate, and gives the instant they were estimated at. */
async function seedOpenRuns(app: Awaited<ReturnType<typeof seededBoot>>): Promise<number> {
  await seedRuns(app, 10);
  const open = await runOf(app, SEEDED.open);
  writeRunState(open, { status: 'running', currentStep: 'implement' });
  await storeRun(app.get(RunRepository), open);
  const plain = await runOf(app, SEEDED.plain);
  writeRunState(plain, { status: 'running', currentStep: 'implement' });
  await storeRun(app.get(RunRepository), plain);
  // The start follows the parent's stored creation, so that an epic's wall clock is not cut to zero on any day.
  const start = Date.parse((await runOf(app, SEEDED.parent)).createdAt) + 60 * 60_000;
  jest.spyOn(Date, 'now').mockReturnValue(start);
  await app.get(RunEtaStore).keep(plain, etaAfter(20 * 60_000, new Date(start).toISOString()));
  return start;
}

describe('RunListRows', () => {
  it('reads no prompt column on the first read, and names and titles a run from its brief head', () =>
    withApp(async (app) => {
      await seedRuns(app, 10);
      const plain = await runOf(app, SEEDED.plain);
      plain.prompt = `Ship the long brief\n${'x'.repeat(5000)}`;
      await storeRun(app.get(RunRepository), plain);
      const rows = app.get(RunListRows);
      const meter = await settledMeter(app);
      const read = await meter.measure(() => rows.read());
      expect(read.sources.some((source) => source.includes('AS "run_prompt"'))).toBe(false);
      expect(read.strings.every((text) => text.length <= 1000)).toBe(true);
      const row = read.result.view.runs.find((entry) => entry.key === SEEDED.plain);
      expect(row?.name).toBe('Ship the long brief');
      expect(row?.title).toBe('Ship the long brief');
    }));

  describe('read', () => {
    const taskNotes = (note: string) =>
      JSON.stringify([
        { id: 'a', title: 'A', description: '', depends: [], files: [], proof: [], note },
        { id: 'b', title: 'B', description: '', depends: [], files: [], proof: [] },
      ]);

    it('gives the same rows again when nothing changed, and keeps the row of an ended run as it was', () =>
      withApp(async (app) => {
        await seedRuns(app, 10);
        const rows = app.get(RunListRows);
        const first = (await rows.read()).view;
        const second = (await rows.read()).view;
        expect(second).toEqual(first);
        expect(second).toEqual(await freshView(app));
        expect(rowOf(second, SEEDED.done)).toBe(rowOf(first, SEEDED.done));
      }));

    it('moves the estimate and the epic sum of open runs with the clock, as a fresh build does', () =>
      withApp(async (app) => {
        const start = await seedOpenRuns(app);
        const rows = app.get(RunListRows);
        const before = (await rows.read()).view;

        jest.spyOn(Date, 'now').mockReturnValue(start + 5 * 60_000);
        const after = (await rows.read()).view;

        expect(rowOf(after, SEEDED.plain)?.eta?.leftMs).not.toBe(rowOf(before, SEEDED.plain)?.eta?.leftMs);
        expect(rowOf(after, SEEDED.parent)?.epic?.durationMs).not.toBe(rowOf(before, SEEDED.parent)?.epic?.durationMs);
        expect(after).toEqual(await freshView(app));
        expect(rowOf(after, SEEDED.done)).toBe(rowOf(before, SEEDED.done));
      }));

    it('builds an ended subtask again when the plan of its parent changes', () =>
      withApp(async (app) => {
        await seedRuns(app, 10);
        const rows = app.get(RunListRows);
        const before = (await rows.read()).view;
        const parent = await runOf(app, SEEDED.parent);
        await app.get(DocumentRepository).putDocument(parent, SUBTASKS_KIND, taskNotes('waits for the review'));
        const after = (await rows.read()).view;
        expect(rowOf(before, SEEDED.done)?.mergeWait).toBe('waits for b');
        expect(rowOf(after, SEEDED.done)?.mergeWait).toBe('waits for the review');
        expect(after).toEqual(await freshView(app));
      }));

    it('gives a run the pipeline now holds the row of a fresh build', () =>
      withApp(async (app) => {
        await seedRuns(app, 10);
        const rows = app.get(RunListRows);
        const before = (await rows.read()).view;
        let release!: () => void;
        const held = new Promise<void>((resolve) => (release = resolve));
        const commands = app.get(CommandService);
        commands.register('answer', () => held.then(() => null));
        await commands.accept('answer', SEEDED.plain, {});
        try {
          const claimed = (await rows.read()).view;
          expect(rowOf(claimed, SEEDED.plain)).toEqual(rowOf(await freshView(app), SEEDED.plain));
          expect(rowOf(claimed, SEEDED.plain)).not.toEqual(rowOf(before, SEEDED.plain));
        } finally {
          release();
        }
        await backgroundWork.settled();
      }));
  });

  describe('update', () => {
    /** One changed subtask of a list of `total` runs: what its update reads and returns, and the statements it runs. */
    async function changedSubtask(app: Awaited<ReturnType<typeof seededBoot>>, total: number) {
      await seedRuns(app, total);
      const rows = app.get(RunListRows);
      const meter = await settledMeter(app);
      await rows.read();
      const child = await runOf(app, SEEDED.open);
      await storeRun(app.get(RunRepository), child);
      app.get(LiveHub).changed(runChanged(child.key));
      // The background work of the change settles before the measure; the update itself does not wait for it.
      await backgroundWork.settled();
      return meter.measure(() => rows.update([runChanged(child.key)], new PhaseTimes(app.get(Clock))));
    }

    it('moves the estimate and the epic sum of open runs with the clock, as a fresh build does, reading no other run', () =>
      withApp(async (app) => {
        const start = await seedOpenRuns(app);
        const rows = app.get(RunListRows);
        const meter = await settledMeter(app);
        const before = (await rows.read()).view;
        const held = rows.latest() as RunSummary[];

        jest.spyOn(Date, 'now').mockReturnValue(start + 5 * 60_000);
        app.get(LiveHub).changed(runChanged(SEEDED.untitled));
        const update = await meter.measure(() =>
          rows.update([runChanged(SEEDED.untitled)], new PhaseTimes(app.get(Clock))),
        );

        const fresh = await freshView(app);
        const ofFresh = (key: string) => rowOf(fresh, key);
        const sent = (key: string) => update.result.rows.find((row) => row.key === key);
        expect(update.result.read).toEqual([SEEDED.untitled]);
        expect(sent(SEEDED.plain)).toEqual(ofFresh(SEEDED.plain));
        expect(sent(SEEDED.plain)?.eta?.leftMs).not.toBe(rowOf(before, SEEDED.plain)?.eta?.leftMs);
        expect(sent(SEEDED.parent)).toEqual(ofFresh(SEEDED.parent));
        expect(sent(SEEDED.parent)?.epic?.durationMs).not.toBe(rowOf(before, SEEDED.parent)?.epic?.durationMs);
        expect(rows.latest()).toEqual(fresh.runs);
        expect(rows.latest()?.find((row) => row.key === SEEDED.done)).toBe(held.find((row) => row.key === SEEDED.done));
        expect(update.strings.filter((text) => text.includes(SEEDED.plain))).toEqual([]);
      }));

    it('reads only the changed subtask and returns it with its parent, whatever the size of the list', () =>
      withApp(async (app) => {
        const small = await changedSubtask(app, 400);
        expect(small.result.read).toEqual([SEEDED.open]);
        expect(small.result.rows.map((row) => row.key).sort()).toEqual([SEEDED.parent, SEEDED.open].sort());
        expect(small.result.removed).toEqual([]);
        expect(small.strings.filter((text) => text.startsWith('plain-'))).toEqual([]);
      }));

    /** What an update reads for these changes of a list already read: the statements it runs and what it returns. */
    async function updateFor(app: Awaited<ReturnType<typeof seededBoot>>, ...changes: LiveChange[]) {
      const meter = await settledMeter(app);
      await seedRuns(app, 10);
      const rows = app.get(RunListRows);
      await rows.read();
      for (const change of changes) app.get(LiveHub).changed(change);
      return meter.measure(() => rows.update(changes, new PhaseTimes(app.get(Clock))));
    }
    const readsDocuments = (sources: string[]) => sources.some((source) => source.includes('"documents"'));

    it('takes the row a status change carries and reads no run for it, and still gives the row of a fresh build', () =>
      withApp(async (app) => {
        await seedRuns(app, 10);
        const rows = app.get(RunListRows);
        await rows.read();
        await app.get(RunRepository).change(SEEDED.plain, (run) => {
          writeRunState(run, { status: 'running', currentStep: 'implement' });
        });
        const meter = await settledMeter(app);

        const update = await meter.measure(() =>
          rows.update([runChanged(SEEDED.plain)], new PhaseTimes(app.get(Clock))),
        );

        const fresh = await freshView(app);
        expect(update.result.read).toContain(SEEDED.plain);
        expect(update.result.rows.find((row) => row.key === SEEDED.plain)).toEqual(rowOf(fresh, SEEDED.plain));
        expect(update.sources.filter((source) => source.includes('FROM "runs" "run"'))).toEqual([]);
      }));

    it('re-reads only the run of a column change and reads no document', () =>
      withApp(async (app) => {
        const update = await updateFor(app, { kind: 'run', key: SEEDED.plain, columns: ['stateReason'] });
        expect(update.result.read).toEqual([SEEDED.plain]);
        expect(update.result.rows.map((row) => row.key)).toEqual([SEEDED.plain]);
        expect(readsDocuments(update.sources)).toBe(false);
      }));

    it('reads the plan of a run for a change of its subtasks document only', () =>
      withApp(async (app) => {
        const update = await updateFor(app, { kind: 'document', key: SEEDED.plain, document: 'subtasks' });
        expect(readsDocuments(update.sources)).toBe(true);
        expect(update.sources.some((source) => source.includes('"documents"') && source.includes('requirements'))).toBe(
          false,
        );
      }));

    it('reads the requirements for a change of its requirements document only for a run with no stored title', () =>
      withApp(async (app) => {
        const untitled = await updateFor(app, { kind: 'document', key: SEEDED.untitled, document: 'requirements' });
        expect(readsDocuments(untitled.sources)).toBe(true);
      }));

    it('reads no requirements for a run with a stored title', () =>
      withApp(async (app) => {
        const meter = await settledMeter(app);
        await seedRuns(app, 10);
        const titled = await runOf(app, SEEDED.plain);
        titled.title = 'Named';
        await storeRun(app.get(RunRepository), titled);
        const rows = app.get(RunListRows);
        await rows.read();
        const change: LiveChange = { kind: 'document', key: SEEDED.plain, document: 'requirements' };
        app.get(LiveHub).changed(change);
        const update = await meter.measure(() => rows.update([change], new PhaseTimes(app.get(Clock))));
        expect(readsDocuments(update.sources)).toBe(false);
      }));

    it('redoes the durations for a visit change and reads no document', () =>
      withApp(async (app) => {
        const update = await updateFor(app, { kind: 'visit', key: SEEDED.plain, step: 'implement' });
        expect(update.result.rows.map((row) => row.key)).toEqual([SEEDED.plain]);
        expect(readsDocuments(update.sources)).toBe(false);
      }));

    it('returns the parent of a subtask only when its change touches what the parent shows', () =>
      withApp(async (app) => {
        const quiet = await updateFor(app, { kind: 'run', key: SEEDED.open, columns: ['title'] });
        expect(quiet.result.rows.map((row) => row.key)).toEqual([SEEDED.open]);
      }));

    it('returns the parent of a subtask whose state changed, as a fresh build shows it', () =>
      withApp(async (app) => {
        await seedRuns(app, 10);
        const rows = app.get(RunListRows);
        await rows.read();
        const child = await runOf(app, SEEDED.open);
        child.status = 'failed';
        child.currentStep = 'checks';
        await storeRun(app.get(RunRepository), child);
        const update = await rows.update(
          [{ kind: 'run', key: child.key, columns: ['status', 'currentStep'] }],
          new PhaseTimes(app.get(Clock)),
        );
        expect(update.rows.map((row) => row.key).sort()).toEqual([SEEDED.open, SEEDED.parent].sort());
        const fresh = (await freshView(app)).runs;
        for (const row of update.rows) expect(row).toEqual(fresh.find((entry) => entry.key === row.key));
      }));

    /** A done run that already holds a plan document, or none, then gains its first subtask. */
    async function firstSubtask(app: Awaited<ReturnType<typeof seededBoot>>, plan: boolean) {
      await seedRuns(app, 10);
      const epic = await runOf(app, SEEDED.plain);
      epic.status = 'done';
      await storeRun(app.get(RunRepository), epic);
      if (plan) {
        const stored = [{ id: 'a', title: 'A', description: '', depends: [], files: [], proof: [] }];
        await app.get(DocumentRepository).putDocument(epic, 'subtasks', JSON.stringify(stored));
      }
      const rows = app.get(RunListRows);
      await rows.read();
      const child = await app.get(RunRepository).openSubtask('first-child', epic.id, 'a');
      const change: LiveChange = { kind: 'run', key: child.key, columns: ['key', 'status', 'parentRunId'] };
      app.get(LiveHub).changed(change);
      const meter = await settledMeter(app);
      const update = await meter.measure(() => rows.update([change], new PhaseTimes(app.get(Clock))));
      return { update, epic };
    }

    it.each([false, true])(
      'gives a done epic that gains its first subtask the row of a fresh build (stored plan: %s)',
      (plan) =>
        withApp(async (app) => {
          const { update, epic } = await firstSubtask(app, plan);
          expect(update.result.read).toContain(epic.key);
          const fresh = (await freshView(app)).runs;
          expect(update.result.rows.map((row) => row.key)).toContain(epic.key);
          for (const row of update.result.rows) expect(row).toEqual(fresh.find((entry) => entry.key === row.key));
          expect(
            update.sources.some((source) => source.includes('"documents"') && source.includes('requirements')),
          ).toBe(false);
          // The old assertion (0, or 1) passed only because the old SQLite meter wrapped prepare, and TypeORM's runner caches prepared statements by text, so a statement
          // already run before the meter was not counted; with the cache bypassed on the code before the switch (4b56a035)
          // the same reads appear: the new child's plan and requirements and its
          // parent's plan are the three reads, each one statement whether or not a document is stored. No other run's document is read.
          expect(update.sources.filter((source) => source.includes('"documents"'))).toHaveLength(3);
        }),
    );

    it('keeps the parent plan mark of a child when the re-read fails, for the next update', () =>
      withApp(async (app) => {
        await seedRuns(app, 10);
        const epic = await runOf(app, SEEDED.plain);
        epic.status = 'done';
        await storeRun(app.get(RunRepository), epic);
        const rows = app.get(RunListRows);
        await rows.read();
        const child = await app.get(RunRepository).openSubtask('first-child', epic.id, 'a');
        const change: LiveChange = { kind: 'run', key: child.key, columns: ['key', 'status', 'parentRunId'] };
        app.get(LiveHub).changed(change);
        jest.spyOn(app.get(RunRepository), 'listedRuns').mockRejectedValueOnce(new Error('boom'));
        await expect(rows.update([change], new PhaseTimes(app.get(Clock)))).rejects.toThrow('boom');
        const update = await rows.update([change], new PhaseTimes(app.get(Clock)));
        expect(update.read).toContain(epic.key);
        const fresh = (await freshView(app)).runs;
        for (const row of update.rows) expect(row).toEqual(fresh.find((entry) => entry.key === row.key));
      }));

    it('gives a run whose claim changes the state of a fresh build, reading no plan', () =>
      withApp(async (app) => {
        await seedRuns(app, 10);
        const rows = app.get(RunListRows);
        await rows.read();
        let release!: () => void;
        const held = new Promise<void>((resolve) => (release = resolve));
        const commands = app.get(CommandService);
        commands.register('answer', () => held.then(() => null));
        await commands.accept('answer', SEEDED.plain, {});
        try {
          const meter = meterDatabase(app.get(DataSource), untilOnlyHeldCommandLeft);
          const update = await meter.measure(() => rows.update([], new PhaseTimes(app.get(Clock))));
          const fresh = (await freshView(app)).runs;
          for (const row of update.result.rows) expect(row).toEqual(fresh.find((entry) => entry.key === row.key));
          expect(update.result.read).toContain(SEEDED.plain);
          // The old assertion (none) passed only because the old meter missed statements the runner had cached (measured
          // on 4b56a035 with the cache bypassed: one read): the one read is the requirements of the claimed run.
          expect(update.sources.filter((source) => source.includes('"documents"'))).toHaveLength(1);
        } finally {
          release();
        }
        await backgroundWork.settled();
      }));

    it('runs the same statements when the kept runs double', async () => {
      let few: string[] = [];
      await withApp(async (app) => {
        few = (await changedSubtask(app, 100)).sources;
      });
      await withApp(async (app) => {
        expect((await changedSubtask(app, 200)).sources).toEqual(few);
      });
      expect(few.length).toBeGreaterThan(0);
    });

    it('leaves the cost of an open run as read when a call row is written with no change, and moves it on a change', () =>
      withApp(async (app) => {
        await seedRuns(app, 10);
        const rows = app.get(RunListRows);
        const calls = app.get(AgentCallRepository);
        await seedCall(calls, { runKey: SEEDED.plain, usd: 1 });
        await rows.read();
        await seedCall(calls, { runKey: SEEDED.plain, usd: 0.5 });
        const child = await runOf(app, SEEDED.open);
        app.get(RunRepository).notify(child.key);
        await rows.update([runChanged(child.key)], new PhaseTimes(app.get(Clock)));
        const plain = (await rows.update([runChanged(SEEDED.plain)], new PhaseTimes(app.get(Clock)))).rows[0];
        expect(plain.usd).toBe(1);
        expect((await rows.read()).view.runs.find((row) => row.key === SEEDED.plain)?.usd).toBe(1);

        app.get(RunRepository).notify(SEEDED.plain);
        expect((await rows.read()).view.runs.find((row) => row.key === SEEDED.plain)?.usd).toBe(1.5);
      }));

    it("moves only the run's row and its parent's for an in-flight spend", () =>
      withApp(async (app) => {
        await seedRuns(app, 10);
        const rows = app.get(RunListRows);
        const meter = await settledMeter(app);
        await rows.read();
        await seedCall(app.get(AgentCallRepository), { runKey: SEEDED.open, usd: 1.25 });
        app.get(LiveHub).log({
          key: SEEDED.open,
          step: 'implement',
          at: 0,
          text: '',
          usage: { tokensIn: 1, tokensOut: 1, usd: 1.25 },
        });

        const update = await meter.measure(() => rows.update([], new PhaseTimes(app.get(Clock))));

        expect(update.result.rows.map((row) => row.key).sort()).toEqual([SEEDED.parent, SEEDED.open].sort());
        const byKey = (key: string) => update.result.rows.find((row) => row.key === key);
        expect(byKey(SEEDED.open)?.usd).toBe(1.25);
        expect(byKey(SEEDED.parent)?.epic?.usd).toBe(1.25);
        expect(update.sources.join(' ')).not.toContain('agent_exchanges');
      }));

    it('times each phase on the PhaseTimes it is given', () =>
      withApp(async (app) => {
        await seedRuns(app, 10);
        const rows = app.get(RunListRows);
        await rows.read();
        const child = await runOf(app, SEEDED.open);
        app.get(RunRepository).notify(child.key);
        const phases = new PhaseTimes(new FakeClock());
        await rows.update([runChanged(child.key)], phases);
        const named = phases
          .line()
          .split(', ')
          .map((part) => part.replace(/ \d+ ms$/, ''));
        expect(named).toEqual(['re-read', 'documents', 'states', 'assemble']);
      }));

    it('returns a removed run and the parent row without it', () =>
      withApp(async (app) => {
        await seedRuns(app, 10);
        const rows = app.get(RunListRows);
        await rows.read();
        const child = await runOf(app, SEEDED.open);
        await app.get(RunRepository).remove(child);
        app.get(RunRepository).notify(child.key);
        const update = await rows.update([runChanged(child.key)], new PhaseTimes(app.get(Clock)));
        expect(update.removed).toEqual([child.key]);
        expect(update.rows.map((row) => row.key)).toEqual([SEEDED.parent]);
        expect((await rows.read()).view.runs.find((row) => row.key === SEEDED.parent)).toEqual(update.rows[0]);
      }));

    it('still reports a removed run when the update that found it failed', () =>
      withApp(async (app) => {
        await seedRuns(app, 10);
        const rows = app.get(RunListRows);
        await rows.read();
        const child = await runOf(app, SEEDED.open);
        await app.get(RunRepository).remove(child);
        app.get(RunRepository).notify(child.key);
        jest.spyOn(app.get(RunRepository), 'listedRuns').mockRejectedValueOnce(new Error('boom'));
        await expect(rows.update([runChanged(child.key)], new PhaseTimes(app.get(Clock)))).rejects.toThrow('boom');
        const update = await rows.update([runChanged(child.key)], new PhaseTimes(app.get(Clock)));
        expect(update.removed).toEqual([child.key]);
      }));

    it('still reports a removed run after a page read found it first', () =>
      withApp(async (app) => {
        await seedRuns(app, 10);
        const rows = app.get(RunListRows);
        await rows.read();
        const child = await runOf(app, SEEDED.open);
        await app.get(RunRepository).remove(child);
        app.get(RunRepository).notify(child.key);
        expect((await rows.read()).view.runs.map((row) => row.key)).not.toContain(child.key);
        const update = await rows.update([runChanged(child.key)], new PhaseTimes(app.get(Clock)));
        expect(update.removed).toEqual([child.key]);
        expect(update.rows.map((row) => row.key)).toEqual([SEEDED.parent]);
        const next = await rows.update([], new PhaseTimes(app.get(Clock)));
        expect(next).toEqual({ rows: [], removed: [], read: [] });
      }));

    it('still returns a run a page read read again, once', () =>
      withApp(async (app) => {
        await seedRuns(app, 10);
        const rows = app.get(RunListRows);
        await rows.read();
        await app.get(DocumentRepository).putDocument(await runOf(app, SEEDED.plain), 'requirements', 'changed');
        await rows.read();
        const update = await rows.update([], new PhaseTimes(app.get(Clock)));
        expect(update.read).toEqual([SEEDED.plain]);
        expect(update.rows.map((row) => row.key)).toEqual([SEEDED.plain]);
        expect((await rows.update([], new PhaseTimes(app.get(Clock)))).read).toEqual([]);
      }));
  });

  it('gives an ended run its ended time and a plain run its steps, and an epic neither', () =>
    withApp(async (app) => {
      await seedRuns(app, 10);
      const runs = app.get(RunRepository);
      const ended = await runOf(app, SEEDED.open);
      writeRunState(ended, { status: 'done', currentStep: 'commit', doneAt: '2026-11-12T09:00:00Z' });
      await storeRun(runs, ended);
      const rows = (await freshView(app)).runs;
      const row = (key: string) => rows.find((entry) => entry.key === key);
      expect(row(SEEDED.open)?.endedAt).toBe('2026-11-12T09:00:00Z');
      expect(row(SEEDED.plain)).not.toHaveProperty('endedAt');
      expect(row(SEEDED.plain)?.steps).toEqual(expect.objectContaining({ done: expect.any(Number) }));
      expect(row(SEEDED.parent)).not.toHaveProperty('steps');
      expect(row(SEEDED.parent)).toHaveProperty('taskCounts');
    }));

  it('counts the bar of a row from the stored step rows, and a status change alone updates it in one read', () =>
    withApp(async (app) => {
      await seedRuns(app, 10);
      const plain = await runOf(app, SEEDED.plain);
      const rows = app.get(RunListRows);
      const steps = (view: { runs: RunSummary[] }) => rowOf(view, SEEDED.plain)?.steps;
      const before = (await rows.read()).view;
      expect(steps(before)).toEqual({ done: 0, running: 0, waiting: 13, blocked: 0 });

      await repositoryOpenRow(app, plain.id, 'requirements', 'done');
      await repositoryOpenRow(app, plain.id, 'code-review-code', 'done');
      await repositoryOpenRow(app, plain.id, 'code-review', 'running');
      await repositoryOpenRow(app, plain.id, 'implement', 'failed');
      const status: LiveChange = { kind: 'status', key: SEEDED.plain, step: 'code-review' };
      app.get(LiveHub).changed(status);
      const meter = await settledMeter(app);
      const update = await meter.measure(() => rows.update([status], new PhaseTimes(app.get(Clock))));
      const expected = { done: 1, running: 1, waiting: 10, blocked: 1 };
      expect(update.result.rows.map((row) => [row.key, row.steps])).toEqual([[SEEDED.plain, expected]]);
      expect(update.sources.filter((source) => source.includes('step_stats'))).toHaveLength(1);
      // The status change wrote no run column, so the run row the list keeps is not read again.
      expect(update.sources.filter((source) => source.includes('"runs"'))).toEqual([]);
      expect(steps(await freshView(app))).toEqual(expected);
    }));

  it('reads the cost and time of every run from its row, a done run with an old stored final_figures too', () =>
    withApp(async (app) => {
      await seedRuns(app, 10);
      await backgroundWork.settled();
      const rows = app.get(RunListRows);
      const data = app.get(DataSource);
      const figuresOf = async (key: string) => {
        const row = (await rows.read()).view.runs.find((run) => run.key === key);
        return { usd: row?.usd, durationMs: row?.durationMs };
      };
      const setRow = (key: string, usd: number, ms: number) =>
        data.query(`UPDATE runs SET spent_usd = $2, active_ms = $3 WHERE key = $1`, [key, usd, ms]);
      const old = JSON.stringify({
        usd: 40,
        elapsedMs: 0,
        durationMs: 41_000,
        returns: 4,
        mergeRequests: [],
        steps: [],
        waits: [],
      });
      await data.query(`UPDATE runs SET final_figures = $2 WHERE key = $1`, [SEEDED.done, old]);
      await setRow(SEEDED.plain, 1, 60_000);
      await setRow(SEEDED.done, 2, 5_000);

      const meter = await settledMeter(app);
      const first = await meter.measure(figuresOf.bind(null, SEEDED.plain));
      expect(first.result).toEqual({ usd: 1, durationMs: 60_000 });
      const reads = first.sources.join(' ');
      expect(reads).not.toContain('agent_exchanges');
      // The only read of step rows is the newest status of each step: cost and time are not summed from them.
      expect(first.sources.filter((source) => source.includes('step_stats'))).toEqual(
        first.sources.filter((source) => source.includes('DISTINCT ON (run_id, step)')),
      );
      expect(await figuresOf(SEEDED.done)).toEqual({ usd: 2, durationMs: 5_000 });

      await setRow(SEEDED.plain, 1.5, 90_000);
      await setRow(SEEDED.done, 3, 9_000);
      app.get(RunRepository).notify(SEEDED.plain);
      app.get(RunRepository).notify(SEEDED.done);
      expect(await figuresOf(SEEDED.plain)).toEqual({ usd: 1.5, durationMs: 90_000 });
      expect(await figuresOf(SEEDED.done)).toEqual({ usd: 3, durationMs: 9_000 });

      await data.query(`UPDATE runs SET final_figures = NULL WHERE key = $1`, [SEEDED.done]);
      app.get(RunRepository).notify(SEEDED.done);
      expect(await figuresOf(SEEDED.done)).toEqual({ usd: 3, durationMs: 9_000 });
    }));

  it('keeps a list equal to a fresh build after changes, a new run, a removed run and a merged subtask', () =>
    withApp(async (app) => {
      await seedRuns(app, 400);
      const rows = app.get(RunListRows);
      const runs = app.get(RunRepository);
      const documents = app.get(DocumentRepository);
      await rows.read();
      const same = async () => expect((await rows.read()).view).toEqual(await freshView(app));

      await documents.putDocument(await runOf(app, SEEDED.untitled), 'requirements', 'Another\n');
      await same();

      const open = await runOf(app, SEEDED.open);
      open.status = 'failed';
      open.currentStep = 'checks';
      await storeRun(runs, open);
      await same();

      let release!: () => void;
      const held = new Promise<void>((resolve) => (release = resolve));
      const commands = app.get(CommandService);
      commands.register('answer', () => held.then(() => null));
      await commands.accept('answer', SEEDED.plain, {});
      await same();
      release();
      await backgroundWork.settled();
      await same();

      await app.get(VisitRepository).finishVisit(await runOf(app, SEEDED.plain), {
        ...visit('implement', 'done'),
        durationMs: 4000,
      });
      await same();

      const backlogs = app.get(BacklogRepository);
      const backlog = await backlogs.saveBacklog(backlogFor('swarmloop'));
      const third = await backlogs.saveMilestone({
        backlogId: backlog.id as number,
        number: 3,
        title: 'Third',
        goal: '',
        status: 'active',
        createdAt: NOW,
      });
      const fourth = await backlogs.saveMilestone({
        backlogId: backlog.id as number,
        number: 4,
        title: 'Fourth',
        goal: '',
        status: 'active',
        createdAt: NOW,
      });
      const saved = await backlogs.saveTask(taskIn(backlog.id as number, third.id as number, 'plain-2'));
      await same();
      await backlogs.transaction((writers) =>
        writers.saveTask({ ...taskIn(backlog.id as number, fourth.id as number, 'plain-2'), id: saved.id }),
      );
      await same();

      await runs.openWaiting('brand-new', '/target');
      await same();
      await runs.remove(await runOf(app, 'plain-3'));
      await same();

      const done = await runOf(app, SEEDED.done);
      done.mergeOutcome = JSON.stringify({ merged: {} });
      await storeRun(runs, done);
      await same();
    }));

  it('answers a watch of the active list with the runs of a fresh build', () =>
    withApp(async (app) => {
      await seedRuns(app, 40);
      const watches = app.get(LiveWatches);
      const told: Array<[string, unknown]> = [];
      watches.connect({ id: 'socket', login: null, emit: (name, entry) => told.push([name, entry]) });
      const query = { part: 'active' as const, q: '' };
      await watches.watch('socket', 'runs', query);
      const { runs, ...rest } = pageOf((await freshView(app)).runs, query);
      expect(told).toEqual([['runs', { query, rows: { items: runs }, page: { view: rest } }]]);
    }));

  it('answers a watch with a change made while no socket was connected, which no read has taken yet', () =>
    withApp(async (app) => {
      await seedRuns(app, 10);
      await app.get(RunListRows).read();
      await app.get(RunRepository).change(SEEDED.open, (run) =>
        writeRunState(run, {
          status: 'waiting',
          currentStep: 'implement',
          reason: { code: REASON.loopLimit, message: 'waits for a person' },
        }),
      );
      // No socket is connected, so the publish reads nothing: the change waits, marked, for the next read.
      app.get(LiveHub).changed(runChanged(SEEDED.open));
      await backgroundWork.settled();
      const watches = app.get(LiveWatches);
      const told: Array<[string, unknown]> = [];
      watches.connect({ id: 'socket', login: null, emit: (name, entry) => told.push([name, entry]) });
      const query = { part: 'active' as const, q: '' };
      await watches.watch('socket', 'runs', query);
      const { runs, ...rest } = pageOf((await freshView(app)).runs, query);
      expect(told).toEqual([['runs', { query, rows: { items: runs }, page: { view: rest } }]]);
    }));
});
