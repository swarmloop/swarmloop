import 'reflect-metadata';
import { existsSync } from 'fs';
import { join } from 'path';
import { ERROR_CODES } from '../contract/reasons/error-codes';
import { VisitRepository } from '../history/visits/visit.repository';
import { checkDocker } from './check-docker.spec-helpers';
import { bootEpicFlow, epicMainKit, FEATURE, KEY, MANIFEST, NOTE, task } from './flow-epic-main.spec-helpers';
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

  const { runs, bare, treeOf, childKey, seedEpic, landOnMain, backlogPass, block, isIn, notes, stateOf } = epicMainKit(
    () => flow,
  );

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const rebaseKeys = () => sent.filter((command) => command.type === 'rebase').map((command) => command.key);

  it('moves the epic and its subtasks with no person, and the subtask blocked by a check passes its checks on the new tree', async () => {
    await boot(MANIFEST);
    await seedEpic([task('b')]);
    await block('b', ERROR_CODES.CHECK_FAILED, 'checks');
    const head = landOnMain('src/fix.ts', 'export const fix = 1;\n');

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
});
