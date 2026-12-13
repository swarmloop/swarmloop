import 'reflect-metadata';
import { storeRun } from '../../testing/store-run.spec-helpers';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import fsPromises, { mkdir, mkdtemp, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { checkOutputPath } from '../../core/output/check-output';
import { CheckCommandRepository } from '../../history/commands/check-command.repository';
import type { RunEntity } from '../../history/entities';
import { repositoryVisit } from '../../history/repository.spec-helpers';
import { RunRepository } from '../../history/runs/run.repository';
import { VisitRepository } from '../../history/visits/visit.repository';
import { save } from '../../testing/runs.spec-helpers';
import { seededBoot } from '../runs-boot.spec-helpers';
import { RunQueriesService } from './run-queries.service';

async function withApp(
  test: (queries: RunQueriesService, app: Awaited<ReturnType<typeof seededBoot>>, root: string) => Promise<void>,
) {
  const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-log-'));
  const app = await seededBoot(root);
  try {
    await mkdir(join(root, 'data'), { recursive: true });
    await test(app.get(RunQueriesService), app, root);
  } finally {
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
}

async function attempt(visits: VisitRepository, run: RunEntity, attemptId: string, step: string): Promise<void> {
  const stat = await visits.finishVisit(run, { ...repositoryVisit(), step });
  stat.attemptId = attemptId;
  await visits.saveStat(stat);
}

const log = (root: string, name: string, body: string) => writeFile(join(root, 'data', name), body);

describe('step log api', () => {
  it('reads the file of an attempt, the newest file without one, and a reviewer log of the parent attempt', async () => {
    await withApp(async (queries, app, root) => {
      const run = await save(app.get(RunRepository), 'proj-1', 'implement', 'waiting');
      const visits = app.get(VisitRepository);
      await attempt(visits, run, 'att-1', 'implement');
      await attempt(visits, run, 'rev-1', 'code-review');
      await log(root, 'proj-1-implement-att-1-output.txt', 'first\n');
      await log(root, 'proj-1-code-review-security-rev-1-output.txt', 'reviewer\n');
      expect((await queries.stepLog('proj-1', 'implement', 'att-1')).text).toBe('first\n');
      expect((await queries.stepLog('proj-1', 'implement', null)).text).toBe('first\n');
      expect((await queries.stepLog('proj-1', 'code-review-security', 'rev-1')).text).toBe('reviewer\n');
    });
  });

  it('reads the newest chat output with attempt rows stored, though no row names the chat attempt', async () => {
    await withApp(async (queries, app, root) => {
      const run = await save(app.get(RunRepository), 'proj-4', 'implement', 'waiting');
      await attempt(app.get(VisitRepository), run, 'att-1', 'implement');
      await log(root, 'proj-4-implement-att-1-output.txt', 'work\n');
      await log(root, 'proj-4-chat-talk-9-output.txt', 'answer\n');
      expect((await queries.stepLog('proj-4', 'chat', null)).text).toBe('answer\n');
    });
  });

  it('lists data/ only for a lookup with no attempt to start from', async () => {
    await withApp(async (queries, app, root) => {
      const run = await save(app.get(RunRepository), 'proj-5', 'implement', 'waiting');
      await attempt(app.get(VisitRepository), run, 'att-1', 'implement');
      await log(root, 'proj-5-implement-att-1-output.txt', 'work\n');
      const listing = jest.spyOn(fsPromises, 'readdir');
      try {
        expect((await queries.stepLog('proj-5', 'implement', 'att-1')).text).toBe('work\n');
        expect((await queries.step('proj-5', 'implement')).visits[0].logBytes).toBe(5);
        expect(listing).not.toHaveBeenCalled();
        await queries.stepLog('proj-5', 'implement', null);
        expect(listing).toHaveBeenCalledTimes(1);
      } finally {
        listing.mockRestore();
      }
    });
  });

  it('takes the size of the log of a stored visit from its file, however long', async () => {
    await withApp(async (queries, app, root) => {
      const run = await save(app.get(RunRepository), 'proj-6', 'implement', 'waiting');
      await attempt(app.get(VisitRepository), run, 'att-1', 'implement');
      const body = Array.from({ length: 20_000 }, (_, index) => `line ${index}`).join('\n');
      await log(root, 'proj-6-implement-att-1-output.txt', body);
      const [visit] = (await queries.step('proj-6', 'implement')).visits;
      expect(Buffer.byteLength(body)).toBeGreaterThan(3 * 64 * 1024);
      expect(visit).toMatchObject({ logBytes: Buffer.byteLength(body) });
      expect(visit).not.toHaveProperty('logLines');
    });
  });

  it('reads the active attempt of the running step and redacts tokens', async () => {
    await withApp(async (queries, app, root) => {
      const runs = app.get(RunRepository);
      const run = await save(runs, 'proj-2', 'plan', 'running');
      run.activeAttempt = 'live-1';
      await storeRun(runs, run);
      await log(root, 'proj-2-plan-live-1-output.txt', 'push ghp_abcdef123456 done\n');
      expect((await queries.stepLog('proj-2', 'plan', 'live-1')).text).toBe('push *** done\n');
    });
  });

  it('answers an empty file with an empty log', async () => {
    await withApp(async (queries, app, root) => {
      await save(app.get(RunRepository), 'proj-3', 'plan', 'waiting');
      await log(root, 'proj-3-plan-output.txt', '');
      expect((await queries.stepLog('proj-3', 'plan', null)).text).toBe('');
    });
  });

  it('refuses paths, unknown runs, unknown steps, foreign attempts and missing files with 404', async () => {
    await withApp(async (queries, app, root) => {
      const run = await save(app.get(RunRepository), 'proj-4', 'implement', 'waiting');
      await attempt(app.get(VisitRepository), run, 'att-1', 'implement');
      await log(root, 'proj-4-implement-att-1-output.txt', 'x');
      await log(root, 'proj-4-plan-att-1-output.txt', 'secret');
      const refused = [
        ['../..', 'plan', null],
        ['/etc', 'plan', null],
        ['nope', 'plan', null],
        ['proj-4', '../../etc/passwd', null],
        ['proj-4', '/etc/passwd', null],
        ['proj-4', 'swarmloop', null],
        ['proj-4', 'implement', '../att-1'],
        ['proj-4', 'implement', '/etc/passwd'],
        ['proj-4', 'plan', 'att-1'],
        ['proj-4', 'commit', null],
      ] as const;
      for (const [key, step, attempt] of refused) {
        await expect(queries.stepLog(key, step, attempt)).rejects.toBeInstanceOf(NotFoundException);
      }
    });
  });

  describe('paging', () => {
    const numbered = Array.from({ length: 10 }, (_, index) => `line ${index + 1}\n`).join('');

    async function seeded(test: (queries: RunQueriesService) => Promise<void>): Promise<void> {
      await withApp(async (queries, app, root) => {
        const run = await save(app.get(RunRepository), 'proj-5', 'implement', 'waiting');
        await attempt(app.get(VisitRepository), run, 'att-1', 'implement');
        await log(root, 'proj-5-implement-att-1-output.txt', numbered);
        await test(queries);
      });
    }

    it('answers the last bytes first, an earlier slice by before, and starts each slice at a line start', async () => {
      await seeded(async (queries) => {
        const read = (paging: { before?: string; size?: string }) =>
          queries.stepLog('proj-5', 'implement', 'att-1', paging);
        const last = await read({ size: '20' });
        expect(last).toEqual({ text: 'line 9\nline 10\n', length: numbered.length, from: numbered.length - 15 });
        const earlier = await read({ before: String(last.from), size: '20' });
        expect(earlier.text).toBe('line 7\nline 8\n');
        expect(earlier.from).toBe(last.from - 14);
        expect((await read({ before: '14', size: '20' })).text).toBe('line 1\nline 2\n');
        expect(await read({ size: '1000' })).toEqual({ text: numbered, length: numbered.length, from: 0 });
        expect((await read({})).text).toBe(numbered);
      });
    });

    it('serves a slice with no newline from its own start, so a long line still pages', async () => {
      await withApp(async (queries, app, root) => {
        const run = await save(app.get(RunRepository), 'proj-7', 'implement', 'waiting');
        await attempt(app.get(VisitRepository), run, 'att-1', 'implement');
        await log(root, 'proj-7-implement-att-1-output.txt', `a\n${'x'.repeat(30)}\n`);
        const read = await queries.stepLog('proj-7', 'implement', 'att-1', { size: '10' });
        expect(read).toMatchObject({ text: 'xxxxxxxxx\n', from: 23 });
      });
    });

    it('reads one slice of a long log and never the whole file', async () => {
      await withApp(async (queries, app, root) => {
        const run = await save(app.get(RunRepository), 'proj-8', 'implement', 'waiting');
        await attempt(app.get(VisitRepository), run, 'att-1', 'implement');
        const body = Array.from({ length: 20_000 }, (_, index) => `line ${index}`).join('\n');
        await log(root, 'proj-8-implement-att-1-output.txt', body);
        const whole = jest.spyOn(fsPromises, 'readFile');
        try {
          const read = await queries.stepLog('proj-8', 'implement', 'att-1', { size: '100' });
          expect(read.length).toBe(Buffer.byteLength(body));
          expect(Buffer.byteLength(read.text)).toBeLessThanOrEqual(100);
          expect(read.text.endsWith('line 19999')).toBe(true);
          expect(whole).not.toHaveBeenCalled();
        } finally {
          whole.mockRestore();
        }
      });
    });

    it('redacts the slice, and refuses a value that is not a count', async () => {
      await withApp(async (queries, app, root) => {
        const run = await save(app.get(RunRepository), 'proj-6', 'implement', 'waiting');
        await attempt(app.get(VisitRepository), run, 'att-1', 'implement');
        await log(root, 'proj-6-implement-att-1-output.txt', 'a\npush ghp_abcdef123456 done\nb\n');
        const tail = await queries.stepLog('proj-6', 'implement', 'att-1', { size: '30' });
        expect(tail.text).toBe('push *** done\nb\n');
        expect(tail.length).toBe('a\npush ghp_abcdef123456 done\nb\n'.length);
        await expect(queries.stepLog('proj-6', 'implement', 'att-1', { size: '-1' })).rejects.toBeInstanceOf(
          BadRequestException,
        );
        await expect(queries.stepLog('proj-6', 'implement', 'att-1', { before: 'x' })).rejects.toBeInstanceOf(
          BadRequestException,
        );
      });
    });
  });

  describe('the log of a check command', () => {
    async function checksRun(app: Awaited<ReturnType<typeof seededBoot>>, root: string, key: string, body: string) {
      const run = await save(app.get(RunRepository), key, 'checks', 'waiting');
      await app.get(CheckCommandRepository).add({
        runId: run.id,
        attemptId: 'att-1',
        repo: 'billing-api',
        command: 'npm test',
        commandIndex: 0,
      });
      await writeFile(checkOutputPath(root, key, 'checks', 'att-1', 0), body);
    }

    it('pages the output of a command with fifty thousand lines through the step log route', async () => {
      await withApp(async (queries, app, root) => {
        const body = `${Array.from({ length: 50_000 }, (_, line) => `line ${line}`).join('\n')}\n`;
        await checksRun(app, root, 'proj-8', body);
        const last = await queries.stepLog('proj-8', 'checks', null, { command: '0', size: '30' });
        expect(last).toMatchObject({ text: 'line 49998\nline 49999\n', length: Buffer.byteLength(body) });
        const earlier = await queries.stepLog('proj-8', 'checks', 'att-1', {
          command: '0',
          before: String(last.from),
          size: '12',
        });
        expect(earlier.text).toBe('line 49997\n');
      });
    });

    it('refuses a command that is not in the history of the run', async () => {
      await withApp(async (queries, app, root) => {
        await checksRun(app, root, 'proj-9', 'one\n');
        for (const command of ['1', '-1', '../0', 'x']) {
          await expect(queries.stepLog('proj-9', 'checks', 'att-1', { command })).rejects.toBeInstanceOf(
            NotFoundException,
          );
        }
        await expect(queries.stepLog('proj-9', 'checks', 'att-2', { command: '0' })).rejects.toBeInstanceOf(
          NotFoundException,
        );
      });
    });

    it('answers 404 for a command that has not written yet', async () => {
      await withApp(async (queries, app) => {
        const run = await save(app.get(RunRepository), 'proj-10', 'checks', 'running');
        await app
          .get(CheckCommandRepository)
          .add({ runId: run.id, attemptId: 'att-1', repo: 'billing-api', command: 'npm test', commandIndex: 0 });
        await expect(queries.stepLog('proj-10', 'checks', 'att-1', { command: '0' })).rejects.toBeInstanceOf(
          NotFoundException,
        );
      });
    });
  });
});
