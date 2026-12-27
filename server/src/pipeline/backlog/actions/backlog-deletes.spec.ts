import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { AppConfig } from '../../../config/env/env';
import { testEnv } from '../../../config/env/env.spec-helpers';
import { backgroundWork } from '../../../core/runtime/background-work';
import type { RunEntity } from '../../../history/entities';
import type { BacklogRecord } from '../../../history/backlog/writers';
import { storeRun } from '../../../testing/store-run.spec-helpers';
import type { CommandService } from '../../commands/command.service';
import { PlaceKeeper } from '../../places/place-keeper';
import { activeBacklog, deletesOver, withBacklogHarness } from '../main/backlog.spec-helpers';
import type { backlogHarness } from '../main/backlog.spec-helpers';
import { BacklogActionSupport } from './action-support';

type Harness = Awaited<ReturnType<typeof backlogHarness>>;

/** The removals of this spec: a command door that records each command, and that removes the run's row on remove. */
function removals(h: Harness, calls: string[], beforeRemove: () => void = () => undefined) {
  const commands = {
    submit: async (type: string, key: string, payload: object) => {
      calls.push(`${type} ${key} ${JSON.stringify(payload)}`);
      if (type === 'remove') {
        beforeRemove();
        await h.runs.remove((await h.runs.findRun(key)) as RunEntity);
      }
      return { value: undefined, receipt: {} };
    },
  } as unknown as CommandService;
  const config = new AppConfig(testEnv({ SWARMLOOP_ROOT: h.db.root }));
  const keeper = new PlaceKeeper(h.runs, config);
  return deletesOver(h.db.app, config, new BacklogActionSupport(h.backlogs, h.db.clock), commands, keeper);
}

/** A run of the backlog, running or waiting. */
async function runOf(h: Harness, key: string, backlogId: number, running: boolean): Promise<void> {
  const run = h.runs.newWaitingRun(key, null, 'ada');
  run.backlogId = backlogId;
  await storeRun(h.runs, run);
  if (running) await h.runs.change(key, (row) => (row.status = 'running'));
}

/** The marked backlog as the pass reads it, or nothing when it is not marked. */
async function markedOf(h: Harness): Promise<BacklogRecord[]> {
  const stored = await h.backlogs.storedBacklog('one');
  return stored?.deleting ? [stored.record] : [];
}

describe('BacklogDeletes', () => {
  it('refuses a delete by anyone but the owner, and a second delete of a backlog already marked', () =>
    withBacklogHarness(async (h) => {
      await activeBacklog(h);
      const deletes = removals(h, []);
      await expect(deletes.mark('bob', 'one')).rejects.toThrow(ForbiddenException);
      await deletes.mark('ada', 'one');
      await expect(deletes.mark('ada', 'one')).rejects.toThrow(NotFoundException);
    }));

  it('stops the running run, then removes it with its merge requests kept open, and purges the backlog', () =>
    withBacklogHarness(async (h) => {
      const { id } = await activeBacklog(h);
      await runOf(h, 'run-a', id, true);
      const calls: string[] = [];
      const deletes = removals(h, calls);
      await deletes.mark('ada', 'one');
      deletes.resume(await markedOf(h));
      await backgroundWork.settled();

      expect(calls).toEqual(['stop run-a {}', 'remove run-a {"keepRequests":true}']);
      expect(await h.backlogs.storedBacklog('one')).toBeNull();
    }));

  it('stops a waiting run and an epic waiting on its running part before the first removal', () =>
    withBacklogHarness(async (h) => {
      const { id } = await activeBacklog(h);
      await runOf(h, 'run-w', id, false);
      await runOf(h, 'epic-d', id, false);
      const epic = (await h.runs.findRun('epic-d')) as RunEntity;
      await h.runs.openSubtask('part-d', epic.id, 'd', 'ada');
      await h.runs.change('part-d', (row) => (row.status = 'running'));
      const calls: string[] = [];
      const deletes = removals(h, calls);
      await deletes.mark('ada', 'one');
      deletes.resume(await markedOf(h));
      await backgroundWork.settled();

      const firstRemove = calls.findIndex((call) => call.startsWith('remove'));
      expect(calls.slice(0, firstRemove).sort()).toEqual(['stop epic-d {}', 'stop run-w {}']);
      expect(calls.filter((call) => call.startsWith('remove'))).toHaveLength(2);
    }));

  it('leaves the mark when a removal fails, and the next resume finishes the removal', () =>
    withBacklogHarness(async (h) => {
      const { id } = await activeBacklog(h);
      await runOf(h, 'run-a', id, true);
      let hostDown = true;
      const deletes = removals(h, [], () => {
        if (hostDown) throw new Error('the code host does not answer');
      });
      await deletes.mark('ada', 'one');
      deletes.resume(await markedOf(h));
      await backgroundWork.settled();
      expect((await h.backlogs.storedBacklog('one'))?.deleting).toBe(true);

      hostDown = false;
      deletes.resume(await markedOf(h));
      await backgroundWork.settled();
      expect(await h.backlogs.storedBacklog('one')).toBeNull();
    }));

  it('starts no second removal while one of the backlog runs', () =>
    withBacklogHarness(async (h) => {
      const { id } = await activeBacklog(h);
      await runOf(h, 'run-a', id, true);
      const calls: string[] = [];
      const deletes = removals(h, calls);
      await deletes.mark('ada', 'one');
      const marked = await markedOf(h);
      deletes.resume(marked);
      deletes.resume(marked);
      await backgroundWork.settled();

      expect(calls.filter((call) => call.startsWith('remove'))).toHaveLength(1);
    }));
});
