import { storeRun } from '../../testing/store-run.spec-helpers';
import { BadRequestException } from '@nestjs/common';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { filterRuns, nested } from '../../contract/views/run-list';
import { RunRepository } from '../../history/runs/run.repository';
import { REASON } from '../../contract/reasons/reason-words';
import { writeRunState } from '../../history/run-state';
import { pageOf } from './run-list-page';
import { freshView, seedRuns, SEEDED } from './run-list-rows.spec-helpers';
import { seededBoot } from '../runs-boot.spec-helpers';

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
    writeRunState(run, { status: 'done', currentStep: 'commit' });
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
  it('answers every active top-level run with its subtasks', () =>
    withApp(async (app) => {
      await seedRuns(app, 50);
      const { runs } = await freshView(app);
      const page = pageOf(runs, { part: 'active', q: '' });
      expect(page.next).toBeNull();
      expect(page.runs.map((run) => run.key)).toEqual(filterRuns(runs, '', 'active').visible.map((run) => run.key));
      expect(page.runs.map((run) => run.key)).toEqual(
        expect.arrayContaining([SEEDED.parent, SEEDED.done, SEEDED.open]),
      );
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

  it('answers a cursor this list did not give with 400', () =>
    withApp(async (app) => {
      await seedRuns(app, 10);
      const { runs } = await freshView(app);
      for (const cursor of ['nonsense', Buffer.from('{"createdAt":1}').toString('base64url')]) {
        expect(() => pageOf(runs, { part: 'done', q: '', cursor })).toThrow(BadRequestException);
      }
    }));
});
