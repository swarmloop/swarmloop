import 'reflect-metadata';
import { existsSync } from 'fs';
import { join } from 'path';
import { ERROR_CODES } from '../contract/reasons/error-codes';
import { VisitRepository } from '../history/visits/visit.repository';
import { checkDocker } from './check-docker.spec-helpers';
import { gate } from '../core/runtime/background-work.spec-helpers';
import { CommandRepository } from '../history/commands/command.repository';
import { CommandService } from '../pipeline/commands/command.service';
import { installScripts } from '../pipeline/lifecycle/driving/run-driver.spec-helpers';
import {
  askOnce,
  bootEpicFlow,
  CommittingAgent,
  driveParts,
  epicMainKit,
  FEATURE,
  holdMove,
  KEY,
  MANIFEST,
  NOTE,
  task,
  type PartVisit,
} from './flow-epic-main.spec-helpers';
import type { createFlowHarness } from './flow-harness';
import { git } from './runs.spec-helpers';

describe('a running epic takes what lands on main, from a backlog pass', () => {
  let flow: Awaited<ReturnType<typeof createFlowHarness>>;
  /** The commands the app accepted, in order. */
  let sent: { type: string; key: string }[];
  /** The checks pass in a worktree that holds `src/fix.ts`, the fix that lands on main. */
  const docker = checkDocker((launch) =>
    launch.mounts.some((mount) => existsSync(join(mount.hostPath, 'src', 'fix.ts'))) ? 0 : 1,
  );

  async function boot(repoFiles?: Record<string, string>): Promise<void> {
    sent = [];
    flow = await bootEpicFlow(sent, docker, repoFiles);
  }

  const {
    runs,
    documents,
    bare,
    treeOf,
    childKey,
    seedEpic,
    landOnMain,
    mergeFix,
    backlogPass,
    block,
    isIn,
    notes,
    stateOf,
  } = epicMainKit(() => flow);

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const rebaseKeys = () => sent.filter((command) => command.type === 'rebase').map((command) => command.key);

  it('moves the epic and its subtasks with no person, and the subtask blocked by a check passes its checks on the new tree', async () => {
    await boot(MANIFEST);
    await seedEpic([task('b')]);
    await block('b', ERROR_CODES.CHECK_FAILED, 'checks');
    const head = landOnMain('src/fix.ts', 'export const fix = 1;\n');
    await mergeFix(head);

    await backlogPass();

    expect(isIn(flow.tree, head)).toBe(true);
    const moved = git(flow.tree, ['rev-parse', 'HEAD']);
    expect(git(bare(), ['rev-parse', FEATURE])).toBe(moved);
    expect(rebaseKeys()[0]).toBe(KEY);
    expect(new Set(rebaseKeys())).toEqual(new Set([KEY, childKey('b')]));
    expect(flow.launched).toContain(childKey('b'));
    expect(isIn(treeOf('b'), moved)).toBe(true);
    expect(await notes('b')).toContain(NOTE);
    // The machine started b again at its checks; they pass on the new tree and fail on the old one.
    const visits = flow.app.app.get(VisitRepository);
    const before = (await visits.listStats((await runs().findRun(childKey('b')))!.id)).length;
    await flow.app.pipeline.step('checks', childKey('b'));
    const after = await visits.listStats((await runs().findRun(childKey('b')))!.id);
    expect(after.slice(before).map((visit) => visit.step)).toEqual(['checks']);
    expect((await stateOf(childKey('b'))).state).not.toBe('blocked');
    expect(docker.spawned.at(-1)?.mounts.some((mount) => existsSync(join(mount.hostPath, 'src', 'fix.ts')))).toBe(true);
    expect(sent.every((command) => ['rebase', 'resume'].includes(command.type))).toBe(true);
  });

  describe('a part that has to ask its planner while the epic takes a fix of main', () => {
    const PART = childKey('b');
    const headOf = (tree: string) => git(tree, ['rev-parse', 'HEAD']);
    /** True when `ancestor` is in the history of `sha`. */
    const holds = (sha: string, ancestor: string) => git(flow.tree, ['merge-base', sha, ancestor]) === ancestor;
    /** The setup of the environment passes, whatever the worktree holds. */
    const setupDocker = checkDocker(() => 0);
    let visits: PartVisit[];
    /** The heads the part's checks started on. */
    let checks: string[];
    let started: ReturnType<typeof gate>;

    /**
     * The part's implement visits note the heads of their worktree; the first one waits for `hold` when given, and
     * ends with the part going on to its next step when `goesOn` is set.
     */
    async function bootPart({ hold, goesOn = false }: { hold?: Promise<void>; goesOn?: boolean } = {}): Promise<void> {
      await boot(MANIFEST);
      driveParts(flow);
      await seedEpic([task('b')]);
      visits = [];
      checks = [];
      started = gate();
      installScripts(
        flow.app,
        {
          implement: async (visit, ctx) => {
            // The epic's own implement step is this script too: it is no visit of the part.
            if (ctx.opened.run.key !== PART) return { outcome: 'waiting', exitCode: 0 };
            const start = headOf(treeOf('b'));
            started.open();
            if (visit === 1 && hold) await hold;
            visits.push({ start, end: headOf(treeOf('b')) });
            return { outcome: goesOn && visit === 1 ? 'ok' : 'waiting', exitCode: 0 };
          },
          checks: (_visit, ctx) => {
            if (ctx.opened.run.key === PART) checks.push(headOf(treeOf('b')));
            return { outcome: 'waiting', exitCode: 0 };
          },
        },
        ['implement', 'checks'],
      );
    }

    /** A fix lands on main and the epic takes it. */
    async function landFix(): Promise<string> {
      const head = landOnMain('src/fix.ts', 'export const fix = 1;\n');
      await mergeFix(head);
      await flow.backlog().scheduler.tick();
      return head;
    }

    async function implementVisits(): Promise<number> {
      const run = (await runs().findRun(PART))!;
      const stats = await flow.app.app.get(VisitRepository).listStats(run.id);
      return stats.filter((stat) => stat.step === 'implement').length;
    }

    it.each(['before', 'during'] as const)(
      'moves the part first when its answer comes while the move is %s its run, and starts its visit once on the moved tree',
      async (at) => {
        await bootPart();
        const asking = askOnce(flow, PART);
        const move = holdMove(flow, PART, at);
        await flow.app.pipeline.startDetached(PART);
        const head = await landFix();
        await move.reached;

        asking.answer();
        await Promise.race([asking.waiting, started.passed]);
        move.release();
        await flow.app.settled();

        expect(visits).toHaveLength(1);
        expect(visits[0].end).toBe(visits[0].start);
        expect(holds(visits[0].start, head)).toBe(true);
        expect(await implementVisits()).toBe(1);
        expect((await stateOf(PART)).state).not.toBe('failed');
      },
    );

    it('starts the visit once on the moved tree when its answer comes after the move', async () => {
      await bootPart();
      const asking = askOnce(flow, PART);
      const move = holdMove(flow, PART, 'during');
      await flow.app.pipeline.startDetached(PART);
      const head = await landFix();
      await move.reached;
      move.release();
      const command = await flow.app.app
        .get(CommandRepository)
        .latestOfType((await runs().findRun(PART))!.id, 'rebase');
      await flow.app.app.get(CommandService).outcome(command!);

      asking.answer();
      await flow.app.settled();

      expect(visits).toHaveLength(1);
      expect(visits[0].end).toBe(visits[0].start);
      expect(holds(visits[0].start, head)).toBe(true);
      expect(await implementVisits()).toBe(1);
    });

    it('lets a part that works finish its visit on its tree, takes its result, and moves it before its next step', async () => {
      const visit = gate();
      await bootPart({ hold: visit.passed, goesOn: true });
      await flow.app.pipeline.startDetached(PART);
      await started.passed;
      const before = headOf(treeOf('b'));

      const head = await landFix();
      const command = await flow.app.app.get(CommandRepository).latestOfType((await runs().findRun(KEY))!.id, 'rebase');
      await flow.app.app.get(CommandService).outcome(command!);
      expect(headOf(treeOf('b'))).toBe(before);
      expect(await documents().latestBody(PART, 'pending_rebase')).toContain(NOTE);
      visit.open();
      await flow.app.settled();

      expect(visits[0]).toEqual({ start: before, end: before });
      expect(holds(headOf(treeOf('b')), head)).toBe(true);
      expect(await documents().latestBody(PART, 'pending_rebase')).toBe('');
      expect(checks).toHaveLength(1);
      expect(holds(checks[0], head)).toBe(true);
    });

    it('still refuses a visit whose agent committed: its result is thrown away', async () => {
      sent = [];
      const agent = new CommittingAgent(PART, () => treeOf('b'));
      flow = await bootEpicFlow(sent, setupDocker, MANIFEST, agent, true, ['implement']);
      driveParts(flow);
      await seedEpic([task('b')]);

      await flow.app.pipeline.startDetached(PART);
      await flow.app.settled();

      expect(agent.committed).toBeGreaterThan(0);
      const run = (await runs().findRun(PART))!;
      expect(await documents().latestBody(PART, 'error')).toContain('was committed');
      expect(run.status).not.toBe('done');
    });
  });
});
