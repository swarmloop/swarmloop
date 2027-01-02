import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CheckEntry } from '../image/manifest-types';
import type { BrowserRunner } from './browser/check-run';
import { coreListText } from '../../sandbox/limits/core-slices';
import { rendererSamples } from './browser/renderer-samples';
import { CHECK_CPU_SHARES } from '../../sandbox/launch/launch';
import { RunningWork } from '../../sandbox/containers/running-work';
import { WorkRoom } from '../../sandbox/limits/work-room';
import { WorkPeaks } from '../../history/visits/work-peaks';
import { rendererSandbox, servicesFakes, setup } from './check-pool.spec-helpers';

const GB = 1024 ** 3;

// The folder work is real file I/O, which these specs' counted turns of the event loop do not wait for.
jest.mock('../../sandbox/mounts/run-tmp', () => ({
  runTmpDir: (root: string, key: string, unit: string) => `${root}/worktrees/.tmp/${key}/${unit}`,
  prepareRunTmp: (path: string) => Promise.resolve({ hostPath: path, containerPath: '/tmp' }),
}));

describe('CheckPool', () => {
  describe('the cores of a check', () => {
    const eight = async () => ({ cpus: 8 });
    const e2e = { run: 'npx e2e run', browser: true, artifacts: 'shots', cores: 2, browserCores: 2 };
    /** A fake sandbox that keeps the cores a browser holds, and runs the renderer on them, as MachineLimits does. */
    const holds = () => {
      const held = new Set<number>();
      const events: string[] = [];
      const all = [0, 1, 2, 3, 4, 5, 6, 7];
      let renderer = all;
      /** The renderer's cores change in a later turn, as the docker call that sets them does. */
      const pin = async () => {
        await new Promise((resolve) => setImmediate(resolve));
        renderer = held.size > 0 ? [...held].sort() : all;
      };
      return {
        held,
        events,
        rendererCores: () => renderer,
        holdCores: async (cores: number[]) => {
          cores.forEach((core) => held.add(core));
          events.push(`hold ${cores.join(',')}`);
          await pin();
          return async () => {
            cores.forEach((core) => held.delete(core));
            events.push(`release ${cores.join(',')}`);
            await pin();
          };
        },
      };
    };

    it('runs a check that names no cores on four cores, and one that names cores on those', async () => {
      const { pool, input, repoOf, spawned } = setup({ exits: () => 0, readCores: eight, limit: { value: 1 } });
      const repo = repoOf(
        ['npm test', 'node a.js', 'node b.js'],
        ['npm test', { run: 'node a.js', cores: 1 }, { run: 'node b.js', cores: 12 }],
      );
      await pool.runAll(input, 'a1', [repo]);
      const byCommand = Object.fromEntries(spawned.map((launch) => [launch.project?.shell, launch.cpuSlice]));
      expect(byCommand).toEqual({
        'npm test': { cores: [0, 1, 2, 3] },
        'node a.js': { cores: [0] },
        'node b.js': { cores: [0, 1, 2, 3, 4, 5, 6, 7] },
      });
    });

    it('serves the services of a check on the cores of its place, at the weight of a check', async () => {
      const fakes = servicesFakes();
      const { pool, input, repoOf, spawned } = setup({
        exits: () => 0,
        readCores: eight,
        limit: { value: 1 },
        ...fakes,
      });
      const services = { compose: 'compose.yaml', use: { db: {} } };
      await pool.runAll(input, 'a1', [repoOf(['npm test'], undefined, services)]);
      expect(fakes.started[0]?.served).toEqual({ cpuSlice: { cores: [0, 1, 2, 3] }, cpuShares: CHECK_CPU_SHARES });
      expect(spawned[0]?.cpuSlice).toEqual(fakes.started[0]?.served.cpuSlice);
    });

    describe('with the memory of the room', () => {
      const services = { compose: 'compose.yaml', use: { db: {} } };
      /** A room of 4 GB, and the kept needs of a check of 2 GB and a service of 1 GB. */
      const roomed = () => {
        const work = new RunningWork();
        const room = new WorkRoom(work);
        room.useSize(() => ({ totalBytes: 4 * GB, cpus: 8 }));
        const needs = {
          need: (key: { kind: string }) => ({ memoryBytes: (key.kind === 'service' ? 1 : 2) * GB, cpus: 1 }),
        };
        return { work, room, needs };
      };

      it('waits for memory with none of its services started, then starts them all under its place’s start', async () => {
        const fakes = servicesFakes();
        const { work, room, needs } = roomed();
        room.enter('agent', { memoryBytes: 3 * GB, cpus: 1 }, 'agent');
        const { pool, input, repoOf, helds, logs } = setup({ exits: () => 0, room, needs, work, ...fakes });
        const peaks = new WorkPeaks();
        const running = pool.runAll({ ...input, peaks }, 'a1', [repoOf(['npm test'], undefined, services)]);
        expect(fakes.started).toEqual([]);
        expect(logs.map((log) => log.body)).toEqual(['waiting for memory: needs 3.0 GB, 1.0 GB free\n']);
        room.leave('agent');
        await running;
        expect(fakes.started).toHaveLength(1);
        expect(fakes.started[0]?.start).toBeDefined();
        expect(fakes.started[0]?.start).toBe(helds[0]?.start);
        expect(fakes.started[0]?.peaks).toBe(peaks);
      });

      it('gives the runner of a browser check, and its command, the start of the place that holds its browser cores', async () => {
        const { work, room, needs } = roomed();
        const sandbox = holds();
        let entryStart: string | undefined;
        const browser: BrowserRunner = (_input, _repo, entry, run) => {
          entryStart = entry.start;
          return run({ network: 'swarmloop-check-r1-1', env: [] });
        };
        const { pool, input, repoOf, helds } = setup({
          exits: () => 0,
          readCores: eight,
          holdCores: sandbox.holdCores,
          room,
          needs,
          work,
          browser,
        });
        await pool.runAll(input, 'a1', [repoOf(['npx e2e run'], [e2e])]);
        expect(entryStart).toBeDefined();
        expect(helds[0]?.start).toBe(entryStart);
        expect(sandbox.events).toEqual(['hold 2,3', 'release 2,3']);
      });
    });

    it('holds the browser cores of a browser check until it ends and gives its command the others', async () => {
      const sandbox = holds();
      const seen: { held: number[]; events: string[] }[] = [];
      const browser: BrowserRunner = async (_input, _repo, _entry, run) => {
        const outcome = await run({ network: 'swarmloop-check-r1-1', env: [] });
        seen.push({ held: [...sandbox.held], events: [...sandbox.events] });
        return outcome;
      };
      const { pool, input, repoOf, spawned } = setup({
        exits: () => 0,
        readCores: eight,
        holdCores: sandbox.holdCores,
        browser,
      });
      await pool.runAll(input, 'a1', [repoOf(['npx e2e run'], [e2e])]);
      expect(spawned[0]?.cpuSlice).toEqual({ cores: [0, 1] });
      expect(seen).toEqual([{ held: [2, 3], events: ['hold 2,3'] }]);
      expect(sandbox.events).toEqual(['hold 2,3', 'release 2,3']);
    });

    it('releases the browser cores when the browser check fails', async () => {
      const sandbox = holds();
      const browser: BrowserRunner = () => Promise.reject(new Error('serve failed'));
      const { pool, input, repoOf } = setup({
        exits: () => 0,
        readCores: eight,
        holdCores: sandbox.holdCores,
        browser,
      });
      await expect(pool.runAll(input, 'a1', [repoOf(['npx e2e run'], [e2e])])).rejects.toThrow('serve failed');
      expect(sandbox.events).toEqual(['hold 2,3', 'release 2,3']);
    });

    it('marks a check when it enters the line and again when it takes its place, with the cores its entry names', async () => {
      const { pool, input, repoOf } = setup({ exits: () => 0, readCores: eight, limit: { value: 1 }, tick: 1000 });
      const repo = repoOf(['node a.js', 'node b.js'], [{ run: 'node a.js', cores: 1 }, 'node b.js']);
      await pool.runAll(input, 'a1', [repo]);
      const [first, second] = repo.rows;
      const start = '2026-01-01T00:00:00.000Z';
      expect([first?.queuedAt, first?.startedAt, first?.cores, first?.browserCores]).toEqual([start, start, 1, 0]);
      expect([second?.queuedAt, second?.startedAt, second?.cores, second?.browserCores]).toEqual([
        start,
        '2026-01-01T00:00:01.000Z',
        4,
        0,
      ]);
    });

    it('marks a browser check with the cores of its command and of its browser', async () => {
      const browser: BrowserRunner = (_input, _repo, _entry, run) => run({ network: 'swarmloop-check-r1-1', env: [] });
      const { pool, input, repoOf } = setup({ exits: () => 0, readCores: eight, browser });
      const repo = repoOf(['npx e2e run'], [e2e]);
      await pool.runAll(input, 'a1', [repo]);
      expect([repo.rows[0]?.cores, repo.rows[0]?.browserCores]).toEqual([2, 2]);
    });

    it('samples the renderer from the browser hold to its end, and stops before the cores go back', async () => {
      const sandbox = holds();
      const sampleRenderer = async (_samples: unknown, index: number) => {
        sandbox.events.push(`sample start ${index}`);
        return () => void sandbox.events.push(`sample stop ${index}`);
      };
      const passing = setup({ exits: () => 0, readCores: eight, holdCores: sandbox.holdCores, sampleRenderer });
      await passing.pool.runAll(passing.input, 'a1', [passing.repoOf(['npx e2e run'], [e2e])]);
      const expected = ['hold 2,3', 'sample start 0', 'sample stop 0', 'release 2,3'];
      expect(sandbox.events).toEqual(expected);
      sandbox.events.length = 0;
      const browser: BrowserRunner = () => Promise.reject(new Error('serve failed'));
      const failing = setup({
        exits: () => 0,
        readCores: eight,
        holdCores: sandbox.holdCores,
        sampleRenderer,
        browser,
      });
      await expect(failing.pool.runAll(failing.input, 'a1', [failing.repoOf(['npx e2e run'], [e2e])])).rejects.toThrow(
        'serve failed',
      );
      expect(sandbox.events).toEqual(expected);
    });

    it('samples no renderer for a check without a browser', async () => {
      const sandbox = holds();
      const sampleRenderer = jest.fn();
      const { pool, input, repoOf } = setup({
        exits: () => 0,
        readCores: eight,
        holdCores: sandbox.holdCores,
        sampleRenderer,
      });
      await pool.runAll(input, 'a1', [repoOf(['npm test'])]);
      expect(sandbox.events).toEqual([]);
      expect(sampleRenderer).not.toHaveBeenCalled();
    });

    it('shares eight CPUs between two runs in turn, never above CHECKS_PARALLEL, with the browser cores held to its end', async () => {
      const sandbox = holds();
      let finishBrowser: () => void = () => undefined;
      const browserDone = new Promise<void>((resolve) => (finishBrowser = resolve));
      const browser: BrowserRunner = async (_input, _repo, _entry, run) => {
        const outcome = await run({ network: 'swarmloop-check-r2-1', env: [] });
        const during = [...sandbox.held];
        finishBrowser();
        return Object.assign(outcome, { tail: JSON.stringify(during) });
      };
      const { pool, inputOf, repoOf, spawned, alive } = setup({
        exits: () => 0,
        readCores: eight,
        holdCores: sandbox.holdCores,
        browser,
        limit: { value: 3 },
        holdClose: (launch) => (['a', 'b'].includes(launch.project?.shell ?? '') ? browserDone : undefined),
      });
      const small = repoOf(
        ['a', 'b'],
        [
          { run: 'a', cores: 1 },
          { run: 'b', cores: 2 },
        ],
      );
      const big = repoOf(['c', 'npx e2e run'], ['c', { ...e2e, cores: 1, browserCores: 3 }]);
      await Promise.all([pool.runAll(inputOf('r1'), 'a1', [small]), pool.runAll(inputOf('r2'), 'a2', [big])]);
      const cores = Object.fromEntries(spawned.map((launch) => [launch.project?.shell, launch.cpuSlice?.cores]));
      expect(cores).toEqual({ a: [0], b: [1, 2], c: [3, 4, 5, 6], 'npx e2e run': [3] });
      expect(big.results[1]?.tail).toContain('[4,5,6]');
      expect(sandbox.events).toEqual(['hold 4,5,6', 'release 4,5,6']);
      expect(alive.max).toBeLessThanOrEqual(3);
    });

    it("leaves four cores to a younger run's checks while the dashboard browser check of this repository runs", async () => {
      const own = JSON.parse(readFileSync(join(__dirname, '../../../../.swarmloop.json'), 'utf8')) as {
        checks: CheckEntry[];
      };
      const dashboard = own.checks.find((entry) => typeof entry === 'object' && entry.name === 'dashboard browser');
      if (typeof dashboard !== 'object') throw new Error('the repository has no dashboard browser check');
      const sandbox = holds();
      const younger = ['a', 'b', 'c', 'd'];
      let launched = 0;
      let fourStarted: () => void = () => undefined;
      const all = new Promise<void>((resolve) => (fourStarted = resolve));
      /** Holds the browser check's command until the four checks are placed, or a fixed number of turns pass. */
      const turns = async () => {
        for (let turn = 0; turn < 20; turn += 1) await new Promise((resolve) => setImmediate(resolve));
      };
      const untilPlaced = () => Promise.race([all, turns()]);
      const seen: { held: number[]; placed: number }[] = [];
      const browser: BrowserRunner = async (_input, _repo, _entry, run) => {
        const outcome = await run({ network: 'swarmloop-check-r1-1', env: [] });
        seen.push({ held: [...sandbox.held], placed: launched });
        return outcome;
      };
      const { pool, inputOf, repoOf, spawned } = setup({
        exits: () => 0,
        readCores: eight,
        holdCores: sandbox.holdCores,
        browser,
        limit: { value: 8 },
        holdClose: (launch) => {
          if (launch.project?.shell === dashboard.run) return untilPlaced();
          launched += 1;
          if (launched === younger.length) fourStarted();
          return undefined;
        },
      });
      const older = repoOf([dashboard.run], [dashboard]);
      const youngerRepo = repoOf(
        younger,
        younger.map((run) => ({ run, cores: 1 })),
      );
      await Promise.all([
        pool.runAll(inputOf('r1'), 'a1', [older]),
        pool.runAll(inputOf('r2', '2026-01-01T00:00:01.000Z'), 'a2', [youngerRepo]),
      ]);
      const placed = spawned
        .filter((launch) => younger.includes(launch.project?.shell ?? ''))
        .flatMap((launch) => launch.cpuSlice?.cores ?? []);
      expect(seen[0]?.placed).toBe(younger.length);
      expect(seen[0]?.held).toHaveLength(3);
      expect(spawned.find((launch) => launch.project?.shell === dashboard.run)?.cpuSlice?.cores).toHaveLength(1);
      expect(placed.filter((core) => seen[0]?.held.includes(core))).toEqual([]);
    });

    it('runs the renderer of a browser check on the cores its place holds, and no other place takes them while it runs', async () => {
      const sandbox = holds();
      let finishBrowser: () => void = () => undefined;
      const browserDone = new Promise<void>((resolve) => (finishBrowser = resolve));
      const renderer: { atStart?: number[]; during?: number[] } = {};
      const browser: BrowserRunner = async (_input, _repo, _entry, run) => {
        renderer.atStart = [...sandbox.rendererCores()];
        const outcome = await run({ network: 'swarmloop-check-r2-1', env: [] });
        renderer.during = [...sandbox.rendererCores()];
        finishBrowser();
        return outcome;
      };
      const { pool, inputOf, repoOf, spawned } = setup({
        exits: () => 0,
        readCores: eight,
        holdCores: sandbox.holdCores,
        browser,
        limit: { value: 3 },
        holdClose: (launch) => (['a', 'b'].includes(launch.project?.shell ?? '') ? browserDone : undefined),
      });
      const small = repoOf(
        ['a', 'b'],
        [
          { run: 'a', cores: 1 },
          { run: 'b', cores: 2 },
        ],
      );
      const big = repoOf(['npx e2e run'], [{ ...e2e, cores: 1, browserCores: 3 }]);
      await Promise.all([pool.runAll(inputOf('r1'), 'a1', [small]), pool.runAll(inputOf('r2'), 'a2', [big])]);
      expect(renderer).toEqual({ atStart: [4, 5, 6], during: [4, 5, 6] });
      const others = spawned
        .filter((launch) => ['a', 'b'].includes(launch.project?.shell ?? ''))
        .flatMap((launch) => launch.cpuSlice?.cores ?? []);
      expect(others.sort()).toEqual([0, 1, 2]);
      expect(sandbox.rendererCores()).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    });

    describe('on the sandbox hold code', () => {
      const browserEntry = (name: string) => ({
        run: name,
        browser: true,
        artifacts: name,
        cores: 1,
        browserCores: 2,
      });

      it('runs the renderer on the union of the browser cores of two running browser checks, and keeps the other’s when one ends', async () => {
        const renderer = await rendererSandbox();
        let started = 0;
        let bothStarted: () => void = () => undefined;
        const both = new Promise<void>((resolve) => (bothStarted = resolve));
        const seen: { both?: string; afterFirst?: string } = {};
        const browser: BrowserRunner = async (_input, _repo, _entry, run) => {
          started += 1;
          if (started === 2) bothStarted();
          return run({ network: `swarmloop-check-${started}`, env: [] });
        };
        const { pool, inputOf, repoOf, spawned } = setup({
          exits: () => 0,
          readCores: eight,
          holdCores: (cores) => renderer.sandbox.holdCores(cores),
          browser,
          limit: { value: 3 },
          holdClose: (launch) =>
            launch.project?.shell === 'e2e a'
              ? both.then(() => void (seen.both = renderer.current()))
              : both.then(() => renderer.changed()).then(() => void (seen.afterFirst = renderer.current())),
        });
        const first = repoOf(['e2e a'], [browserEntry('e2e a')]);
        const second = repoOf(['e2e b'], [browserEntry('e2e b')]);
        await Promise.all([pool.runAll(inputOf('r1'), 'a1', [first]), pool.runAll(inputOf('r2'), 'a2', [second])]);
        const browserCores = (shell: string) => {
          const own = spawned.find((launch) => launch.project?.shell === shell)?.cpuSlice?.cores[0] ?? 0;
          return [own + 1, own + 2];
        };
        expect(seen).toEqual({
          both: coreListText({ cores: [...browserCores('e2e a'), ...browserCores('e2e b')] }),
          afterFirst: coreListText({ cores: browserCores('e2e b') }),
        });
        expect(renderer.current()).toBe('0-7');
      });

      it('keeps the renderer’s samples with the visit while the browser check holds its cores', async () => {
        const renderer = await rendererSandbox();
        const browser: BrowserRunner = async (_input, _repo, _entry, run) => {
          await renderer.statsAnswered;
          await new Promise((resolve) => setImmediate(resolve));
          return run({ network: 'swarmloop-check-r1-1', env: [] });
        };
        const clock = { iso: () => '2026-01-01T00:00:00.000Z' };
        const { pool, input, repoOf } = setup({
          exits: () => 0,
          readCores: eight,
          holdCores: (cores) => renderer.sandbox.holdCores(cores),
          sampleRenderer: (samples, index) => rendererSamples({ sandbox: renderer.sandbox, clock }, samples, index),
          browser,
        });
        await pool.runAll(input, 'a1', [repoOf(['e2e a'], [browserEntry('e2e a')])]);
        expect(input.samples?.filter((sample) => sample.source === 'renderer:0')).toEqual([
          { sampledAt: '2026-01-01T00:00:00.000Z', source: 'renderer:0', cpuPercent: 150, rssBytes: 300 * 1024 ** 2 },
        ]);
        expect(renderer.written).toEqual(['1-2', '0-7']);
      });

      it('gives the renderer back to what the checks hold when a browser check fails', async () => {
        const renderer = await rendererSandbox();
        const browser: BrowserRunner = () => Promise.reject(new Error('serve failed'));
        const { pool, input, repoOf } = setup({
          exits: () => 0,
          readCores: eight,
          holdCores: (cores) => renderer.sandbox.holdCores(cores),
          browser,
        });
        await expect(pool.runAll(input, 'a1', [repoOf(['e2e a'], [browserEntry('e2e a')])])).rejects.toThrow(
          'serve failed',
        );
        expect(renderer.written).toEqual(['1-2', '0-7']);
      });

      it('gives the renderer back when the browser check’s command goes away', async () => {
        const renderer = await rendererSandbox();
        const browser: BrowserRunner = (_input, _repo, _entry, run) =>
          run({ network: 'swarmloop-check-r1-1', env: [] });
        const { pool, input, repoOf } = setup({
          exits: () => 137,
          readCores: eight,
          holdCores: (cores) => renderer.sandbox.holdCores(cores),
          browser,
        });
        await expect(pool.runAll(input, 'a1', [repoOf(['e2e a'], [browserEntry('e2e a')])])).rejects.toThrow(
          'ran out of memory',
        );
        expect(renderer.written).toEqual(['1-2', '0-7']);
      });

      it('gives the renderer back when the renderer goes away during a browser check', async () => {
        const renderer = await rendererSandbox();
        const browser: BrowserRunner = async () => ({
          exitCode: 1,
          tail: '',
          rendererDown: 'the renderer did not answer',
        });
        const { pool, input, repoOf } = setup({
          exits: () => 0,
          readCores: eight,
          holdCores: (cores) => renderer.sandbox.holdCores(cores),
          browser,
        });
        const repo = repoOf(['e2e a'], [browserEntry('e2e a')]);
        await pool.runAll(input, 'a1', [repo]);
        expect(repo.results[0]?.rendererDown).toBe('the renderer did not answer');
        expect(renderer.written).toEqual(['1-2', '0-7']);
      });
    });
  });
});
