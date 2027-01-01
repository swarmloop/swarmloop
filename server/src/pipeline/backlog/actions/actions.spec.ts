import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { HostUnavailable } from '../../../core/errors/swarmloop-error';
import { actionsHarness, backlogHarness } from '../main/backlog.spec-helpers';

async function withActions(body: (harness: Awaited<ReturnType<typeof actionsHarness>>) => Promise<void>) {
  const harness = await actionsHarness();
  try {
    await body(harness);
  } finally {
    await harness.close();
  }
}

const NEW = { name: 'shop', repositories: ['web'], mergeMode: 'green' as const };

/** A backlog of `ada` with `count` proposed milestones. */
async function withMilestones(harness: Awaited<ReturnType<typeof actionsHarness>>, count: number) {
  await harness.actions.createBacklog('ada', NEW);
  for (let index = 1; index <= count; index += 1) {
    await harness.actions.proposeMilestone('ada', 'shop', { title: `Part ${index}`, goal: 'Goal' });
  }
}

/** Gives milestone `number` one closed requirement, so its work is done and it can be accepted. */
async function finishWork(harness: Awaited<ReturnType<typeof actionsHarness>>, number: number) {
  const backlog = (await harness.backlogs.findBacklog('shop')) as { id: number };
  const milestone = (await harness.backlogs.milestones(backlog.id)).find((found) => found.number === number);
  await harness.backlogs.saveRequirement({
    milestoneId: milestone?.id as number,
    ref: `M${number}.R9`,
    text: 'Done',
    status: 'closed',
  });
}

type Harness = Awaited<ReturnType<typeof actionsHarness>>;

/** The id of the backlog `shop`. */
async function shopId(harness: Harness): Promise<number> {
  return ((await harness.backlogs.findBacklog('shop')) as { id: number }).id;
}

/** The texts of the lines of `shop` that hold. */
const holding = async (harness: Harness) =>
  (await harness.backlogs.decisions(await shopId(harness))).map((line) => line.text);

const statuses = async (harness: Awaited<ReturnType<typeof actionsHarness>>) =>
  (await harness.queries.view('shop')).milestones.map((milestone) => milestone.status);

describe('BacklogActions', () => {
  it('makes a backlog owned by the actor and shows it in the view and the list', () =>
    withActions(async (harness) => {
      const part = await harness.actions.createBacklog('ada', { ...NEW, repositories: ['web', 'server'] });
      expect(part.own).toMatchObject({ repositories: ['web', 'server'] });
      expect(await harness.queries.view('shop')).toMatchObject({ name: 'shop', owner: 'ada' });
      expect((await harness.queries.list()).map((backlog) => backlog.name)).toEqual(['shop']);
      await expect(harness.queries.view('none')).rejects.toThrow(NotFoundException);
    }));

  it('clones the picked repositories that are not folders yet, and stores their folders', () =>
    withActions(async (harness) => {
      const part = await harness.actions.createBacklog('ada', {
        ...NEW,
        repositories: ['web', 'acme/demo', 'acme/demo'],
      });
      expect(part.own?.repositories).toEqual(['web', 'demo']);
    }));

  it('names a repository that cannot be cloned with the reason, and writes nothing', () =>
    withActions(async (harness) => {
      await expect(harness.actions.createBacklog('ada', { ...NEW, repositories: ['acme/missing'] })).rejects.toThrow(
        new BadRequestException(
          'acme/missing cannot be cloned: acme/missing is not a repository of the connected code hosts',
        ),
      );
      expect(await harness.backlogs.findBacklog('shop')).toBeNull();
    }));

  it('tells the live hub what a person wrote when they accept a milestone, once its write is done', () =>
    withActions(async (harness) => {
      await withMilestones(harness, 1);
      await harness.actions.runBacklog('ada', 'shop');
      await finishWork(harness, 1);
      const seen: Array<Promise<string[]>> = [];
      harness.hub.onBacklogChanged(() => seen.push(statuses(harness)));
      await harness.actions.acceptMilestone('ada', 'shop', 1);
      expect(await Promise.all(seen)).toEqual([['accepted']]);
    }));

  it('tells the live hub nothing for a planner-context write until its turn commits', () =>
    withActions(async (harness) => {
      await harness.actions.createBacklog('ada', NEW);
      let heard = 0;
      harness.hub.onBacklogChanged(() => (heard += 1));
      await harness.actions.proposeMilestone(
        'ada',
        'shop',
        { title: 'Part 1', goal: 'Goal' },
        { turn: 'turn-1', writers: harness.backlogs, afterCommit: [] },
      );
      expect(heard).toBe(0);
      await harness.actions.proposeMilestone('ada', 'shop', { title: 'Part 2', goal: 'Goal' });
      expect(heard).toBe(1);
    }));

  it('queues the proposed milestones behind the one it runs and starts each when the one before is accepted', () =>
    withActions(async (harness) => {
      await withMilestones(harness, 3);
      await harness.actions.runBacklog('ada', 'shop');
      expect(await statuses(harness)).toEqual(['active', 'queued', 'queued']);
      for (const number of [1, 2, 3]) await finishWork(harness, number);

      await harness.actions.proposeMilestone('ada', 'shop', { title: 'Later', goal: '' });
      expect(await statuses(harness)).toEqual(['active', 'queued', 'queued', 'proposed']);

      await harness.actions.acceptMilestone('ada', 'shop', 1);
      expect(await statuses(harness)).toEqual(['accepted', 'active', 'queued', 'proposed']);
      await harness.actions.acceptMilestone('ada', 'shop', 2);
      await harness.actions.acceptMilestone('ada', 'shop', 3);
      expect(await statuses(harness)).toEqual(['accepted', 'accepted', 'accepted', 'proposed']);
    }));

  it('starts a moved queued milestone in its new place when the active one is accepted', () =>
    withActions(async (harness) => {
      await withMilestones(harness, 3);
      await harness.actions.runBacklog('ada', 'shop');
      await finishWork(harness, 1);
      await harness.actions.moveMilestone('ada', 'shop', 3, { after: null });
      const view = await harness.queries.view('shop');
      expect(view.milestones.map((milestone) => milestone.queuedAfter)).toEqual([null, 3, 1]);

      await harness.actions.acceptMilestone('ada', 'shop', 1);
      expect(await statuses(harness)).toEqual(['accepted', 'queued', 'active']);
    }));

  it('queues the proposed milestones in the order they were moved to when it runs the backlog', () =>
    withActions(async (harness) => {
      await withMilestones(harness, 3);
      await harness.actions.moveMilestone('ada', 'shop', 1, { after: 3 });
      await harness.actions.runBacklog('ada', 'shop');
      expect(await statuses(harness)).toEqual(['queued', 'active', 'queued']);
      const view = await harness.queries.view('shop');
      expect(view.milestones.map((milestone) => milestone.queuedAfter)).toEqual([3, null, 2]);
    }));

  it('runs one milestone alone and leaves the others proposed', () =>
    withActions(async (harness) => {
      await withMilestones(harness, 2);
      await harness.actions.runMilestone('ada', 'shop', 2);
      expect(await statuses(harness)).toEqual(['proposed', 'active']);
      await expect(harness.actions.runMilestone('ada', 'shop', 2)).rejects.toThrow(ConflictException);
    }));

  it('queues a milestone it runs behind the end of the queue while one is active', () =>
    withActions(async (harness) => {
      await withMilestones(harness, 4);
      await harness.actions.runMilestone('ada', 'shop', 1);
      await harness.actions.runMilestone('ada', 'shop', 3);
      await harness.actions.runMilestone('ada', 'shop', 2);
      expect(await statuses(harness)).toEqual(['active', 'queued', 'queued', 'proposed']);
      const view = await harness.queries.view('shop');
      expect(view.milestones.map((milestone) => milestone.queuedAfter)).toEqual([null, 3, 1, null]);
      await expect(harness.actions.runMilestone('ada', 'shop', 2)).rejects.toThrow(ConflictException);
    }));

  it('queues every proposed milestone and makes none active while one is active', () =>
    withActions(async (harness) => {
      await withMilestones(harness, 3);
      await harness.actions.runMilestone('ada', 'shop', 1);
      await harness.actions.runBacklog('ada', 'shop');
      expect(await statuses(harness)).toEqual(['active', 'queued', 'queued']);
      expect((await harness.queries.view('shop')).milestones.map((milestone) => milestone.queuedAfter)).toEqual([
        null,
        1,
        2,
      ]);
      await expect(harness.actions.runBacklog('ada', 'shop')).rejects.toThrow(ConflictException);
    }));

  it('a new milestone takes the number after the highest one the backlog ever gave', () =>
    withActions(async (harness) => {
      await withMilestones(harness, 3);
      await harness.actions.proposeMilestone('ada', 'shop', { title: 'Part 4', goal: '' });
      await harness.actions.proposeMilestone('ada', 'shop', { title: 'Part 5', goal: '' });
      expect((await harness.queries.view('shop')).milestones.map((milestone) => milestone.number)).toEqual([
        1, 2, 3, 4, 5,
      ]);
    }));

  it('refuses to accept a milestone while work is left, and leaves it active', () =>
    withActions(async (harness) => {
      await withMilestones(harness, 1);
      await harness.actions.runMilestone('ada', 'shop', 1);
      await expect(harness.actions.acceptMilestone('ada', 'shop', 1)).rejects.toThrow(
        'M1 is not done: it has no tasks and no requirements',
      );
      await harness.actions.addRequirements('ada', 'shop', 1, { texts: ['First', 'Second'] });
      await expect(harness.actions.acceptMilestone('ada', 'shop', 1)).rejects.toThrow(
        'M1 is not done: 2 requirements are open',
      );
      expect(await statuses(harness)).toEqual(['active']);
    }));

  it('refuses to accept a milestone with a task that is not merged or skipped', () =>
    withActions(async (harness) => {
      await withMilestones(harness, 1);
      await harness.actions.runMilestone('ada', 'shop', 1);
      await harness.actions.addTasks('ada', 'shop', [
        { id: 'a', title: 'A', description: 'A', milestone: 1, repositories: ['web'], files: ['a.ts'] },
      ]);
      await expect(harness.actions.acceptMilestone('ada', 'shop', 1)).rejects.toThrow(
        'M1 is not done: 1 task is not merged or skipped',
      );
      expect(await statuses(harness)).toEqual(['active']);
    }));

  it('refuses the owner-only actions to another login and writes nothing', () =>
    withActions(async (harness) => {
      await withMilestones(harness, 1);
      const before = await harness.actionEvents('shop');
      for (const act of [
        () => harness.actions.runBacklog('bob', 'shop'),
        () => harness.actions.runMilestone('bob', 'shop', 1),
        () => harness.actions.addRepository('bob', 'shop', { repository: 'server' }),
        () => harness.actions.acceptMilestone('bob', 'shop', 1),
      ]) {
        await expect(act()).rejects.toThrow(ForbiddenException);
      }
      expect(await statuses(harness)).toEqual(['proposed']);
      expect((await harness.queries.view('shop')).repositories).toEqual(['web']);
      expect(await harness.actionEvents('shop')).toEqual(before);
    }));

  it('holds a task whose repositories are all marked read only after it was added, and the tick says why', async () => {
    const harness = await backlogHarness();
    try {
      harness.setMain('web');
      const backlog = (await harness.seedBacklog('shop', { owner: 'ada' })) as { id: number };
      const milestone = (await harness.seedMilestone(backlog.id, 1)) as { id: number };
      await harness.seedTask(backlog.id, 'one', { milestoneId: milestone.id });
      await harness.actions.setRepositoryAccess('ada', 'shop', { repository: 'web', readOnly: true });
      await harness.tick();
      expect(harness.started()).toEqual([]);
      expect((await harness.task(backlog.id, 'one')).note).toBe('every repository of this task is read only');
    } finally {
      await harness.db.close();
    }
  });

  it('refuses a call with nobody logged in', () =>
    withActions(async (harness) => {
      await expect(harness.actions.createBacklog(null, NEW)).rejects.toThrow(UnauthorizedException);
      expect(await harness.queries.list()).toEqual([]);
    }));

  it('hides a backlog marked for deletion and refuses its name until it is gone', () =>
    withActions(async (harness) => {
      await withMilestones(harness, 1);
      await harness.actions.deleteBacklog('ada', 'shop');
      expect(await harness.queries.list()).toEqual([]);
      await expect(harness.actions.createBacklog('ada', NEW)).rejects.toThrow('still being deleted');
    }));

  it('refuses a bad name, scope, mode and status and writes nothing', () =>
    withActions(async (harness) => {
      await expect(harness.actions.createBacklog('ada', { ...NEW, name: 'a b' })).rejects.toThrow('"name"');
      await expect(harness.actions.createBacklog('ada', { ...NEW, repositories: ['elsewhere'] })).rejects.toThrow(
        'not a checkout project',
      );
      await expect(harness.actions.createBacklog('ada', { ...NEW, mergeMode: 'yolo' as never })).rejects.toThrow(
        '"mergeMode"',
      );
      expect(await harness.queries.list()).toEqual([]);

      await withMilestones(harness, 1);
      await expect(harness.actions.createBacklog('ada', NEW)).rejects.toThrow(ConflictException);
      await expect(harness.actions.acceptMilestone('ada', 'shop', 1)).rejects.toThrow(ConflictException);
      await expect(harness.actions.addRepository('ada', 'shop', { repository: 'elsewhere' })).rejects.toThrow(
        'not a checkout project',
      );
      await expect(harness.actions.addRequirements('ada', 'shop', 1, { texts: ['  '] })).rejects.toThrow('"texts[0]"');
      await expect(harness.actions.addRequirements('ada', 'shop', 9, { texts: ['x'] })).rejects.toThrow(
        NotFoundException,
      );
      const view = await harness.queries.view('shop');
      expect(view.milestones.map((milestone) => milestone.status)).toEqual(['proposed']);
      expect(view.requirements).toEqual([]);
      expect(view.repositories).toEqual(['web']);
    }));

  it('adds requirements as open with the next refs and adds a repository to the scope', () =>
    withActions(async (harness) => {
      await withMilestones(harness, 1);
      await harness.actions.addRequirements('bob', 'shop', 1, { texts: ['First', 'Second'] });
      const part = await harness.actions.addRequirements('ada', 'shop', 1, { texts: ['Third'] });
      expect(part.requirements?.map((requirement) => [requirement.ref, requirement.status])).toEqual([
        ['M1.R1', 'open'],
        ['M1.R2', 'open'],
        ['M1.R3', 'open'],
      ]);
      expect((await harness.actions.addRepository('ada', 'shop', { repository: 'server' })).own?.repositories).toEqual([
        'web',
        'server',
      ]);
    }));

  it('adds a picked repository by cloning it, stores its folder, and changes nothing for one already in scope', () =>
    withActions(async (harness) => {
      await harness.actions.createBacklog('ada', NEW);
      const added = await harness.actions.addRepository('ada', 'shop', { repository: 'acme/demo' });
      expect(added.own?.repositories).toEqual(['web', 'demo']);
      const again = await harness.actions.addRepository('ada', 'shop', { repository: 'acme/demo' });
      expect(again.own).toBeUndefined();
      const folder = await harness.actions.addRepository('ada', 'shop', { repository: 'web' });
      expect(folder.own).toBeUndefined();
      expect((await harness.queries.view('shop')).repositories).toEqual(['web', 'demo']);
      const adds = (await harness.actionEvents('shop')).filter((event) => event.facts.action === 'add repository');
      expect(adds.map((event) => event.facts.repository)).toEqual(['demo']);
    }));

  it('stores the read only picks of a new backlog by their folders, a remote pick included', () =>
    withActions(async (harness) => {
      const part = await harness.actions.createBacklog('ada', {
        ...NEW,
        repositories: ['web', 'acme/demo'],
        readOnly: ['acme/demo'],
      });
      expect(part.own?.readOnly).toEqual(['demo']);
      expect((await harness.queries.view('shop')).readOnly).toEqual(['demo']);
    }));

  it('keeps two access changes and a pause that run together, none overwriting another', () =>
    withActions(async (harness) => {
      await harness.actions.createBacklog('ada', { ...NEW, repositories: ['web', 'server'] });
      await Promise.all([
        harness.actions.setRepositoryAccess('ada', 'shop', { repository: 'web', readOnly: true }),
        harness.actions.setRepositoryAccess('ada', 'shop', { repository: 'server', readOnly: true }),
        harness.actions.pause('ada', 'shop'),
      ]);
      expect([...(await harness.queries.view('shop')).readOnly].sort()).toEqual(['server', 'web']);
      expect((await harness.queries.list()).find((backlog) => backlog.name === 'shop')?.paused).toBe(true);
    }));

  it('stores a repository added read only as read only, a plain add as written, and changes nothing for one in scope', () =>
    withActions(async (harness) => {
      await harness.actions.createBacklog('ada', NEW);
      await harness.actions.addRepository('ada', 'shop', { repository: 'acme/demo', readOnly: true });
      await harness.actions.addRepository('ada', 'shop', { repository: 'server' });
      expect((await harness.queries.view('shop')).readOnly).toEqual(['demo']);
      const again = await harness.actions.addRepository('ada', 'shop', { repository: 'acme/demo', readOnly: false });
      expect(again.own).toBeUndefined();
      expect((await harness.queries.view('shop')).readOnly).toEqual(['demo']);
    }));

  it('lets the owner set a repository read only and back, one event per change, and the answer carries the value', () =>
    withActions(async (harness) => {
      await harness.actions.createBacklog('ada', { ...NEW, repositories: ['web', 'server'] });
      const on = await harness.actions.setRepositoryAccess('ada', 'shop', { repository: 'server', readOnly: true });
      expect(on.own?.readOnly).toEqual(['server']);
      expect((await harness.queries.view('shop')).readOnly).toEqual(['server']);
      const same = await harness.actions.setRepositoryAccess('ada', 'shop', { repository: 'server', readOnly: true });
      expect(same.own).toBeUndefined();
      const off = await harness.actions.setRepositoryAccess('ada', 'shop', { repository: 'server', readOnly: false });
      expect(off.own?.readOnly).toEqual([]);
      expect((await harness.queries.view('shop')).readOnly).toEqual([]);
      const events = (await harness.actionEvents('shop')).filter(
        (event) => event.facts.action === 'set repository access',
      );
      expect(events.map((event) => event.facts.access)).toEqual(['read only', 'written']);
    }));

  it('refuses another person and a repository outside the backlog, and writes nothing', () =>
    withActions(async (harness) => {
      await harness.actions.createBacklog('ada', NEW);
      await expect(
        harness.actions.setRepositoryAccess('bob', 'shop', { repository: 'web', readOnly: true }),
      ).rejects.toThrow(ForbiddenException);
      await expect(
        harness.actions.setRepositoryAccess('ada', 'shop', { repository: 'server', readOnly: true }),
      ).rejects.toThrow('server is not a repository of shop');
      expect((await harness.queries.view('shop')).readOnly).toEqual([]);
      expect((await harness.actionEvents('shop')).some((event) => event.facts.action === 'set repository access')).toBe(
        false,
      );
    }));

  it('takes a task with one written repository beside a read only one, and refuses one that names only read only work', () =>
    withActions(async (harness) => {
      await harness.actions.createBacklog('ada', {
        ...NEW,
        repositories: ['web', 'acme/demo'],
        readOnly: ['acme/demo'],
      });
      await harness.actions.proposeMilestone('ada', 'shop', { title: 'Part', goal: 'Goal' });
      const mixed = { title: 'T', description: 'D', milestone: 1, repositories: ['web', 'demo'], files: ['web/a.ts'] };
      await harness.actions.addTasks('ada', 'shop', [{ id: 'mixed', ...mixed }]);
      await expect(
        harness.actions.addTasks('ada', 'shop', [{ id: 'locked', ...mixed, repositories: ['demo'], files: ['a.ts'] }]),
      ).rejects.toThrow('locked needs a repository that is not read only');
      await expect(
        harness.actions.addTasks('ada', 'shop', [{ id: 'file', ...mixed, files: ['demo/src/a.ts'] }]),
      ).rejects.toThrow('file: demo/src/a.ts is in demo, which is read only');
      await expect(
        harness.actions.addTasks('ada', 'shop', [{ id: 'fix', ...mixed, fixesMain: 'demo' }]),
      ).rejects.toThrow('fix: demo is read only');
    }));

  it('refuses a picked repository that cannot be cloned with the reason, passes a host outage on, and writes nothing', () =>
    withActions(async (harness) => {
      await harness.actions.createBacklog('ada', NEW);
      await expect(harness.actions.addRepository('ada', 'shop', { repository: 'acme/missing' })).rejects.toThrow(
        new BadRequestException(
          'acme/missing cannot be cloned: acme/missing is not a repository of the connected code hosts',
        ),
      );
      const outage: unknown = await harness.actions
        .addRepository('ada', 'shop', { repository: 'acme/down' })
        .catch((error: unknown) => error);
      expect(outage).toBeInstanceOf(HostUnavailable);
      expect((outage as Error).message).not.toContain('cannot be cloned');
      expect((await harness.queries.view('shop')).repositories).toEqual(['web']);
      const adds = (await harness.actionEvents('shop')).filter((event) => event.facts.action === 'add repository');
      expect(adds).toEqual([]);
    }));

  it('pauses and unpauses and records a decision with text, who and time', () =>
    withActions(async (harness) => {
      await harness.actions.createBacklog('ada', NEW);
      await harness.actions.pause('bob', 'shop');
      expect((await harness.backlogs.findBacklog('shop'))?.paused).toBe(true);
      await harness.actions.unpause('bob', 'shop');
      expect((await harness.backlogs.findBacklog('shop'))?.paused).toBe(false);
      const part = await harness.actions.recordDecision('bob', 'shop', { text: ' Use SQLite ' });
      expect(part.lastDecisionId).toBe(1);
      expect(await harness.backlogs.decisions(1)).toMatchObject([{ text: 'Use SQLite', who: 'bob' }]);
    }));

  it('a replaced line ends at once with its reason, and the new line holds', () =>
    withActions(async (harness) => {
      await harness.actions.createBacklog('ada', NEW);
      await harness.actions.recordDecision('ada', 'shop', { text: 'Use SQLite' });
      await harness.actions.recordDecision('ada', 'shop', { text: 'Use Postgres', replaces: [1] });
      const [old] = await harness.backlogs.decisionsByIds(await shopId(harness), [1]);
      expect(old).toMatchObject({ endReason: 'replaced by a newer decision' });
      expect(old.endedAt).toEqual(expect.any(String));
      expect(await holding(harness)).toEqual(['Use Postgres']);
    }));

  it('refuses a line of 401 characters, an unknown or accepted milestone, and a replaced line that is unknown, ended or of another backlog, and writes nothing', () =>
    withActions(async (harness) => {
      await withMilestones(harness, 1);
      await harness.actions.recordDecision('ada', 'shop', { text: 'kept' });
      await harness.actions.recordDecision('ada', 'shop', { text: 'old' });
      await harness.actions.recordDecision('ada', 'shop', { text: 'newer', replaces: [2] });
      await harness.actions.createBacklog('ada', { ...NEW, name: 'other' });
      await harness.actions.recordDecision('ada', 'other', { text: 'elsewhere' });
      const otherId = ((await harness.backlogs.findBacklog('other')) as { id: number }).id;
      const [elsewhere] = await harness.backlogs.decisions(otherId);
      await harness.actions.runMilestone('ada', 'shop', 1);
      await finishWork(harness, 1);
      await harness.actions.acceptMilestone('ada', 'shop', 1);
      await expect(harness.actions.recordDecision('ada', 'shop', { text: 'x'.repeat(401) })).rejects.toThrow(
        BadRequestException,
      );
      await expect(harness.actions.recordDecision('ada', 'shop', { text: 'd', milestone: 9 })).rejects.toThrow(
        NotFoundException,
      );
      await expect(harness.actions.recordDecision('ada', 'shop', { text: 'd', milestone: 1 })).rejects.toThrow(
        ConflictException,
      );
      await expect(harness.actions.recordDecision('ada', 'shop', { text: 'd', replaces: [2] })).rejects.toThrow(
        ConflictException,
      );
      await expect(
        harness.actions.recordDecision('ada', 'shop', { text: 'd', replaces: [elsewhere.id as number] }),
      ).rejects.toThrow(NotFoundException);
      await expect(harness.actions.recordDecision('ada', 'shop', { text: 'd', replaces: [1, 99] })).rejects.toThrow(
        NotFoundException,
      );
      expect(await holding(harness)).toEqual(['kept', 'newer']);
    }));

  it('accepting a milestone ends its decisions with the reason, and deleting one ends its own, and no row is deleted', () =>
    withActions(async (harness) => {
      await withMilestones(harness, 2);
      await harness.actions.runMilestone('ada', 'shop', 1);
      await harness.actions.recordDecision('ada', 'shop', { text: 'for M1', milestone: 1 });
      await harness.actions.recordDecision('ada', 'shop', { text: 'for M2', milestone: 2 });
      await harness.actions.recordDecision('ada', 'shop', { text: 'forever' });
      await finishWork(harness, 1);
      await harness.actions.acceptMilestone('ada', 'shop', 1);
      const id = await shopId(harness);
      expect(await holding(harness)).toEqual(['for M2', 'forever']);
      expect(await harness.backlogs.decisionsByIds(id, [1])).toMatchObject([
        { text: 'for M1', endReason: 'milestone accepted' },
      ]);
      await harness.actions.deleteMilestone('ada', 'shop', 2);
      expect(await harness.backlogs.decisionsByIds(id, [1, 2, 3])).toMatchObject([
        { text: 'for M1', endReason: 'milestone accepted' },
        { text: 'for M2', endReason: 'milestone deleted' },
        { text: 'forever', endedAt: null },
      ]);
    }));

  it('ends a holding line with its reason, and refuses a line that has already ended', () =>
    withActions(async (harness) => {
      await harness.actions.createBacklog('ada', NEW);
      await harness.actions.recordDecision('ada', 'shop', { text: 'Use SQLite' });
      await harness.actions.endDecision('ada', 'shop', { decision: 1, reason: 'no longer true' });
      expect(await harness.backlogs.decisionsByIds(await shopId(harness), [1])).toMatchObject([
        { endReason: 'no longer true' },
      ]);
      expect(await holding(harness)).toEqual([]);
      await expect(harness.actions.endDecision('ada', 'shop', { decision: 1, reason: 'again' })).rejects.toThrow(
        ConflictException,
      );
    }));

  it('with andOlder ends the old lines up to the named one, and leaves newer old lines and holding lines', () =>
    withActions(async (harness) => {
      await harness.actions.createBacklog('ada', NEW);
      const backlogId = await shopId(harness);
      for (const text of ['old 1', 'old 2', 'old 3']) {
        await harness.backlogs.addDecision({
          backlogId,
          text,
          who: 'ada',
          createdAt: '2026-01-01T00:00:00.000Z',
          saidBy: null,
        });
      }
      await harness.actions.recordDecision('ada', 'shop', { text: 'holds' });
      await harness.actions.endDecision('ada', 'shop', { decision: 2, andOlder: true, reason: 'superseded' });
      expect(await harness.backlogs.decisionsByIds(backlogId, [1, 2])).toMatchObject([
        { text: 'old 1', endReason: 'superseded' },
        { text: 'old 2', endReason: 'superseded' },
      ]);
      expect((await harness.backlogs.oldDecisions(backlogId)).map((line) => line.text)).toEqual(['old 3']);
      expect(await holding(harness)).toEqual(['holds']);
    }));

  it('refuses andOlder on a line with a speaker and a line that is not there, and writes nothing', () =>
    withActions(async (harness) => {
      await harness.actions.createBacklog('ada', NEW);
      await harness.actions.recordDecision('ada', 'shop', { text: 'holds' });
      await expect(
        harness.actions.endDecision('ada', 'shop', { decision: 1, andOlder: true, reason: 'x' }),
      ).rejects.toThrow(BadRequestException);
      await expect(harness.actions.endDecision('ada', 'shop', { decision: 9, reason: 'x' })).rejects.toThrow(
        NotFoundException,
      );
      expect(await holding(harness)).toEqual(['holds']);
    }));

  it('records every action with who did it and when', () =>
    withActions(async (harness) => {
      await withMilestones(harness, 1);
      await harness.actions.addRequirements('bob', 'shop', 1, { texts: ['x'] });
      await harness.actions.pause('bob', 'shop');
      await harness.actions.unpause('ada', 'shop');
      await harness.actions.recordDecision('ada', 'shop', { text: 'd' });
      await harness.actions.addRepository('ada', 'shop', { repository: 'server' });
      await harness.actions.runMilestone('ada', 'shop', 1);
      const backlog = (await harness.backlogs.findBacklog('shop')) as { id: number };
      for (const requirement of await harness.backlogs.requirements(backlog.id)) {
        await harness.backlogs.saveRequirement({ ...requirement, status: 'closed' });
      }
      await harness.actions.acceptMilestone('ada', 'shop', 1);
      const events = await harness.actionEvents('shop');
      expect(events.map((event) => [event.facts.action, event.facts.who])).toEqual([
        ['create backlog', 'ada'],
        ['propose milestone', 'ada'],
        ['add requirements', 'bob'],
        ['pause', 'bob'],
        ['unpause', 'ada'],
        ['record decision', 'ada'],
        ['add repository', 'ada'],
        ['run milestone', 'ada'],
        ['accept milestone', 'ada'],
      ]);
      for (const event of events) expect(event.facts.at).toBe(event.createdAt);
    }));

  it('shows the milestones of a backlog in its view', () =>
    withActions(async (harness) => {
      await withMilestones(harness, 1);
      const view = await harness.queries.view('shop');
      expect(view.milestones).toEqual([
        {
          number: 1,
          title: 'Part 1',
          goal: 'Goal',
          status: 'proposed',
          queuedAfter: null,
          etaMs: null,
          cost: { usd: 0, tasksUsd: 0, plannerUsd: 0 },
        },
      ]);
    }));

  it('closes an open requirement with its evidence, and refuses a closed or unknown one and another login', () =>
    withActions(async (harness) => {
      await withMilestones(harness, 1);
      await harness.actions.addRequirements('ada', 'shop', 1, { texts: ['First', 'Second'] });
      const part = await harness.actions.closeRequirement('ada', 'shop', 'M1.R1', { evidence: 'merged in a1b2' });
      expect(part.requirements?.map((requirement) => requirement.status)).toEqual(['closed', 'open']);
      const events = await harness.actionEvents('shop');
      expect(events[events.length - 1].facts).toMatchObject({
        action: 'close requirement',
        requirement: 'M1.R1',
        evidence: 'merged in a1b2',
      });
      await expect(harness.actions.closeRequirement('ada', 'shop', 'M1.R1', { evidence: 'again' })).rejects.toThrow(
        ConflictException,
      );
      await expect(harness.actions.closeRequirement('ada', 'shop', 'M1.R9', { evidence: 'x' })).rejects.toThrow(
        NotFoundException,
      );
      await expect(harness.actions.closeRequirement('ada', 'shop', 'M1.R2', { evidence: ' ' })).rejects.toThrow(
        'empty',
      );
      await expect(harness.actions.closeRequirement('bob', 'shop', 'M1.R2', { evidence: 'x' })).rejects.toThrow(
        ForbiddenException,
      );
    }));

  it('runs the planner context in one transaction: later actions see earlier writes and the record says who', () =>
    withActions(async (harness) => {
      await withMilestones(harness, 1);
      await harness.backlogs.transaction(async (writers) => {
        const context = { turn: 'turn-1', writers, afterCommit: [] };
        await harness.actions.addRequirements('ada', 'shop', 1, { texts: ['First'] }, context);
        await harness.actions.closeRequirement('ada', 'shop', 'M1.R1', { evidence: 'seen' }, context);
        expect(await harness.actions.recordDecision('ada', 'shop', { text: 'd' }, context)).toBeUndefined();
      });
      const view = await harness.queries.view('shop');
      expect(view.requirements.map((requirement) => requirement.status)).toEqual(['closed']);
      const events = (await harness.actionEvents('shop')).slice(2);
      expect(events.map((event) => [event.facts.action, event.facts.via, event.facts.turn])).toEqual([
        ['add requirements', 'the planner', 'turn-1'],
        ['close requirement', 'the planner', 'turn-1'],
        ['record decision', 'the planner', 'turn-1'],
      ]);
      expect((await harness.actionEvents('shop'))[1].facts).not.toHaveProperty('via');
    }));

  it('rolls every write of the planner context back when one action throws', () =>
    withActions(async (harness) => {
      await withMilestones(harness, 1);
      await expect(
        harness.backlogs.transaction(async (writers) => {
          const context = { turn: 'turn-1', writers, afterCommit: [] };
          await harness.actions.addRequirements('ada', 'shop', 1, { texts: ['First'] }, context);
          await harness.actions.closeRequirement('ada', 'shop', 'M1.R5', { evidence: 'x' }, context);
        }),
      ).rejects.toThrow(NotFoundException);
      expect((await harness.queries.view('shop')).requirements).toEqual([]);
    }));

  it('puts a task that fixes main first in the plan for the planner, and last for a person', () =>
    withActions(async (harness) => {
      await withMilestones(harness, 1);
      await harness.actions.runMilestone('ada', 'shop', 1);
      const task = { title: 'T', description: 'D', repositories: ['web'], milestone: 1, files: ['t.ts'] };
      await harness.actions.addTasks('ada', 'shop', [{ id: 'one', ...task }]);
      await harness.actions.addTasks('ada', 'shop', [{ id: 'fix', ...task, fixesMain: 'web' }]);
      expect((await harness.backlogs.tasks(1)).map((record) => record.slug)).toEqual(['one', 'fix']);
      await harness.backlogs.transaction(async (writers) => {
        const context = { turn: 'turn-1', writers, afterCommit: [] };
        await harness.actions.addTasks('ada', 'shop', [{ id: 'fix-two', ...task, fixesMain: 'web' }], context);
      });
      expect((await harness.backlogs.tasks(1)).map((record) => record.slug)).toEqual(['fix-two', 'one', 'fix']);
    }));

  describe('the order of a start', () => {
    const task = (id: string, milestone: number, depends: string[] = [], file = `${id}.ts`) => ({
      id,
      title: id,
      description: id,
      milestone,
      repositories: ['web'],
      files: [file],
      depends,
    });

    /** Four proposed milestones: a1 in M1, b2 in M2, c3 in M3 and it needs a1, d4 in M4. */
    const withNeeds = (body: (harness: Awaited<ReturnType<typeof actionsHarness>>) => Promise<void>) =>
      withActions(async (harness) => {
        await withMilestones(harness, 4);
        await harness.actions.addTasks('ada', 'shop', [
          task('a1', 1),
          task('b2', 2),
          task('c3', 3, ['a1']),
          task('d4', 4),
        ]);
        await body(harness);
      });

    const refusal = 'M3 cannot start before M1, whose unfinished tasks it needs: put M1 first, then use Run backlog';

    it('refuses to start M3 before the M1 its task needs, and changes nothing', () =>
      withNeeds(async (harness) => {
        await expect(harness.actions.runMilestone('ada', 'shop', 3)).rejects.toThrow(refusal);
        expect(await statuses(harness)).toEqual(['proposed', 'proposed', 'proposed', 'proposed']);
      }));

    it('starts M3 behind M1 once M1 is active', () =>
      withNeeds(async (harness) => {
        await harness.actions.runMilestone('ada', 'shop', 1);
        await harness.actions.runMilestone('ada', 'shop', 3);
        expect(await statuses(harness)).toEqual(['active', 'proposed', 'queued', 'proposed']);
      }));

    it('starts M3 behind M1 once M1 is queued before it', () =>
      withNeeds(async (harness) => {
        await harness.actions.runMilestone('ada', 'shop', 2);
        await harness.actions.runMilestone('ada', 'shop', 1);
        await harness.actions.runMilestone('ada', 'shop', 3);
        expect(await statuses(harness)).toEqual(['queued', 'active', 'queued', 'proposed']);
      }));

    it('starts M3 once M1 is accepted', () =>
      withNeeds(async (harness) => {
        await harness.actions.runMilestone('ada', 'shop', 1);
        await harness.actions.skipTask('ada', 'shop', 'a1');
        await harness.actions.acceptMilestone('ada', 'shop', 1);
        await harness.actions.runMilestone('ada', 'shop', 3);
        expect(await statuses(harness)).toEqual(['accepted', 'proposed', 'active', 'proposed']);
      }));

    it('runs the backlog in number order, and refuses a stored order that puts M3 before M1 until M1 comes first', () =>
      withNeeds(async (harness) => {
        await harness.actions.moveMilestone('ada', 'shop', 3, { after: null });
        await expect(harness.actions.runBacklog('ada', 'shop')).rejects.toThrow(refusal);
        expect(await statuses(harness)).toEqual(['proposed', 'proposed', 'proposed', 'proposed']);

        await harness.actions.moveMilestone('ada', 'shop', 1, { after: null });
        await harness.actions.runBacklog('ada', 'shop');
        expect(await statuses(harness)).toEqual(['active', 'queued', 'queued', 'queued']);
      }));

    it('makes the file chain again from the order a start gives, so no edge waits on a milestone queued behind', () =>
      withActions(async (harness) => {
        await withMilestones(harness, 2);
        await harness.actions.addTasks('ada', 'shop', [task('x1', 1, [], 'shared.ts'), task('x2', 2, [], 'shared.ts')]);
        const dependsOf = async () =>
          Object.fromEntries((await harness.backlogs.tasks(1)).map((record) => [record.slug, record.depends]));
        expect(await dependsOf()).toEqual({ x1: [], x2: ['x1'] });

        await harness.actions.runMilestone('ada', 'shop', 2);
        expect(await dependsOf()).toEqual({ x1: ['x2'], x2: [] });
      }));
  });
});
