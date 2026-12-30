import type { RunSummary } from '../../../contract/api';
import { storeRun } from '../../../testing/store-run.spec-helpers';
import { BadRequestException } from '@nestjs/common';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { filterRuns, nested } from '../../../contract/views/run-list';
import { RunRepository } from '../../../history/runs/run.repository';
import { REASON } from '../../../contract/reasons/reason-words';
import { writeRunState } from '../../../history/run-state';
import { pageOf } from './page';
import { freshView, seedRuns, SEEDED } from './rows.spec-helpers';
import { seededBoot } from '../../runs-boot.spec-helpers';

async function withApp(body: (app: Awaited<ReturnType<typeof seededBoot>>) => Promise<void>): Promise<void> {
  const app = await seededBoot(await mkdtemp(join(tmpdir(), 'swarmloop-run-list-page-')));
  try {
    await body(app);
  } finally {
    await app.close();
  }
}

/** Makes every plain run done, so the done part has many top-level runs. */
async function finishPlain(app: Awaited<ReturnType<typeof seededBoot>>, total: number): Promise<void> {
  const runs = app.get(RunRepository);
  for (let n = 1; n <= total - 4; n++) {
    const run = (await runs.findRun(`plain-${n}`))!;
    writeRunState(run, { status: 'done', currentStep: 'commit', merge: { merged: {} } });
    await storeRun(runs, run);
  }
}

/** Makes the first `total` plain runs planned: waiting and not started. */
async function planPlain(app: Awaited<ReturnType<typeof seededBoot>>, total: number): Promise<void> {
  const runs = app.get(RunRepository);
  for (let n = 1; n <= total; n++) {
    const run = (await runs.findRun(`plain-${n}`))!;
    const reason = { code: REASON.notStarted, on: 'backlog' as const, message: 'Waits for f95' };
    writeRunState(run, { status: 'waiting', reason, at: '2026-11-30T10:00:00.000Z' });
    await storeRun(runs, run);
  }
}

describe('pageOf', () => {
  it('answers every active top-level run without its subtask rows', () =>
    withApp(async (app) => {
      await seedRuns(app, 50);
      const { runs } = await freshView(app);
      const page = pageOf(runs, { part: 'active', q: '' });
      expect(page.next).toBeNull();
      expect(page.runs.map((run) => run.key)).toEqual(
        nested(filterRuns(runs, '', 'active').visible).tops.map((run) => run.key),
      );
      expect(page.runs.map((run) => run.key)).toEqual(
        expect.arrayContaining([SEEDED.parent, SEEDED.untitled, SEEDED.plain]),
      );
      expect(page.runs.some((run) => run.parentKey)).toBe(false);
    }));

  it('answers the subtask rows of one epic with the parent query, whatever the part, text or cursor', () =>
    withApp(async (app) => {
      await seedRuns(app, 30);
      const { runs } = await freshView(app);
      const page = pageOf(runs, { part: 'done', q: 'nothing matches', cursor: 'unused', parent: SEEDED.parent });
      expect(page.runs.map((run) => run.key).sort()).toEqual([SEEDED.done, SEEDED.open]);
      expect(page.next).toBeNull();
      expect(pageOf(runs, { part: 'all', q: '', parent: SEEDED.untitled }).runs).toEqual([]);
    }));

  it('still matches the text of a subtask row, and answers its epic', () =>
    withApp(async (app) => {
      await seedRuns(app, 30);
      const { runs } = await freshView(app);
      const page = pageOf(runs, { part: 'all', q: SEEDED.open });
      expect(page.runs.map((run) => run.key)).toEqual([SEEDED.parent]);
      expect(page.counts).toEqual(filterRuns(runs, '', 'all').counts);
    }));

  it('gives an epic row its task counts and whether a subtask needs a look', () =>
    withApp(async (app) => {
      await seedRuns(app, 30);
      const { runs } = await freshView(app);
      const epic = pageOf(runs, { part: 'active', q: '' }).runs.find((run) => run.key === SEEDED.parent)!;
      expect(epic.taskCounts).toBeDefined();
      expect(epic.tasksNeedLook).toBe(false);
    }));

  it('pages done runs 20 at a time, newest first, with none twice or missing', () =>
    withApp(async (app) => {
      await seedRuns(app, 64);
      await finishPlain(app, 64);
      const { runs } = await freshView(app);
      const expected = filterRuns(runs, '', 'done').visible.map((run) => run.key);
      const seen: string[] = [];
      let cursor: string | undefined;
      let pages = 0;
      do {
        const page = pageOf(runs, { part: 'done', q: '', cursor });
        seen.push(...page.runs.map((run) => run.key));
        expect(nested(page.runs).tops).toHaveLength(20);
        expect(page.next === null).toBe(pages === 2);
        pages += 1;
        cursor = page.next ?? undefined;
      } while (cursor);
      expect(pages).toBe(Math.ceil(60 / 20));
      expect(seen).toEqual(expected);
      expect(new Set(seen).size).toBe(seen.length);
    }));

  it('pages planned runs 20 at a time and keeps them out of the other parts', () =>
    withApp(async (app) => {
      await seedRuns(app, 64);
      await planPlain(app, 45);
      const { runs } = await freshView(app);
      const first = pageOf(runs, { part: 'planned', q: '' });
      const second = pageOf(runs, { part: 'planned', q: '', cursor: first.next! });
      const third = pageOf(runs, { part: 'planned', q: '', cursor: second.next! });
      const seen = [first, second, third].flatMap((page) => page.runs.map((run) => run.key));
      expect(seen).toEqual(filterRuns(runs, '', 'planned').visible.map((run) => run.key));
      expect(seen).toHaveLength(45);
      expect(third.next).toBeNull();
      expect(first.counts.planned).toBe(45);
      expect(pageOf(runs, { part: 'active', q: '' }).runs.map((run) => run.key)).not.toContain('plain-1');
      expect(pageOf(runs, { part: 'all', q: '' }).counts.all).toBe(first.counts.all);
    }));

  it('matches the text as filterRuns does and counts every part', () =>
    withApp(async (app) => {
      await seedRuns(app, 30);
      const { runs } = await freshView(app);
      const page = pageOf(runs, { part: 'all', q: 'plain-1' });
      const expected = filterRuns(runs, 'plain-1', 'all');
      expect(page.runs).toEqual(expected.visible.slice(0, page.runs.length));
      expect(page.otherMatches).toBe(expected.otherMatches);
      expect(page.counts).toEqual(filterRuns(runs, '', 'all').counts);
    }));

  it('goes back to the first page from the older page, and gives no previous cursor on the first', () =>
    withApp(async (app) => {
      await seedRuns(app, 64);
      await finishPlain(app, 64);
      const { runs } = await freshView(app);
      const first = pageOf(runs, { part: 'done', q: '' });
      const second = pageOf(runs, { part: 'done', q: '', cursor: first.next! });
      const third = pageOf(runs, { part: 'done', q: '', cursor: second.next! });
      expect(first.previous).toBeNull();
      expect(third.next).toBeNull();
      expect(pageOf(runs, { part: 'done', q: '', cursor: second.previous! })).toEqual(first);
      expect(pageOf(runs, { part: 'done', q: '', cursor: third.previous! })).toEqual(second);
      const back = pageOf(runs, { part: 'done', q: '', cursor: second.previous! });
      expect(pageOf(runs, { part: 'done', q: '', cursor: back.next! })).toEqual(second);
    }));

  it('stops the newer page at the cursor when fewer than a page of runs are newer', () =>
    withApp(async (app) => {
      await seedRuns(app, 64);
      await finishPlain(app, 64);
      const { runs } = await freshView(app);
      const tops = nested(filterRuns(runs, '', 'done').visible).tops;
      const cursor = (key: string, dir: string) => {
        const top = tops.find((run) => run.key === key)!;
        return Buffer.from(JSON.stringify({ createdAt: top.createdAt, key, dir })).toString('base64url');
      };
      const newer = pageOf(runs, { part: 'done', q: '', cursor: cursor(tops[5].key, 'newer') });
      expect(nested(newer.runs).tops.map((run) => run.key)).toEqual(tops.slice(0, 5).map((run) => run.key));
      expect(newer.previous).toBeNull();
      expect(newer.next).not.toBeNull();
    }));

  it('reads a cursor without a direction as older', () =>
    withApp(async (app) => {
      await seedRuns(app, 64);
      await finishPlain(app, 64);
      const { runs } = await freshView(app);
      const first = pageOf(runs, { part: 'done', q: '' });
      const given = JSON.parse(Buffer.from(first.next!, 'base64url').toString('utf8')) as Record<string, unknown>;
      delete given.dir;
      const old = Buffer.from(JSON.stringify(given)).toString('base64url');
      expect(pageOf(runs, { part: 'done', q: '', cursor: old })).toEqual(
        pageOf(runs, { part: 'done', q: '', cursor: first.next! }),
      );
    }));

  it('answers the needs-you part whole, like the active part', () =>
    withApp(async (app) => {
      await seedRuns(app, 50);
      const { runs } = await freshView(app);
      const page = pageOf(runs, { part: 'needs-you', q: '' });
      expect(page.next).toBeNull();
      expect(page.previous).toBeNull();
      expect(page.runs.map((run) => run.key)).toEqual(filterRuns(runs, '', 'needs-you').visible.map((run) => run.key));
    }));

  it('answers a cursor this list did not give with 400', () =>
    withApp(async (app) => {
      await seedRuns(app, 10);
      const { runs } = await freshView(app);
      for (const cursor of ['nonsense', Buffer.from('{"createdAt":1}').toString('base64url')]) {
        expect(() => pageOf(runs, { part: 'done', q: '', cursor })).toThrow(BadRequestException);
      }
    }));
});

describe('pageOf with filters', () => {
  const rows = Array.from({ length: 50 }, (_, n) => {
    const key = `r-${String(n).padStart(2, '0')}`;
    return {
      key,
      name: key,
      title: key,
      state: 'done',
      parentKey: null,
      stateReason: null,
      outcome: n % 2 === 0 ? 'merged' : 'closed',
      createdAt: `2026-12-01T10:${String(59 - n).padStart(2, '0')}:00.000Z`,
    };
  }) as unknown as RunSummary[];

  it('pages a filtered done part older and newer, and keeps the filtered counts', () => {
    const query = { part: 'done' as const, q: '', outcome: 'merged' as const };
    const first = pageOf(rows, query);
    expect(first.runs).toHaveLength(20);
    expect(first.counts.done).toBe(25);
    const second = pageOf(rows, { ...query, cursor: first.next! });
    expect(second.runs).toHaveLength(5);
    expect(second.next).toBeNull();
    expect(second.counts.done).toBe(25);
    expect(pageOf(rows, { ...query, cursor: second.previous! })).toEqual(first);
  });

  it('answers an empty page with zero counts when nothing matches', () => {
    const page = pageOf(rows, { part: 'done', q: '', backlog: 'nowhere' });
    expect(page.runs).toEqual([]);
    expect(page.counts.all).toBe(0);
  });
});
