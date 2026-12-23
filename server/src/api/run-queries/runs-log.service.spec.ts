import 'reflect-metadata';
import { NotFoundException } from '@nestjs/common';
import fsPromises, { mkdir, mkdtemp, rm, writeFile } from 'fs/promises';
import { existsSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { logMessages } from '../../contract/readable-log/readable-log';
import { runtimeFor } from '../../integrations/agent-runtime/agent-runtime.registry';
import { checkOutputPath } from '../../core/output/check-output';
import { runLogDir, runLogPath } from '../../core/output/run-logs';
import { CheckCommandRepository } from '../../history/commands/check-command.repository';
import { repositoryVisit } from '../../history/repository.spec-helpers';
import { RunRepository } from '../../history/runs/run.repository';
import { VisitRepository } from '../../history/visits/visit.repository';
import { save } from '../../testing/runs.spec-helpers';
import { seededBoot } from '../runs-boot.spec-helpers';
import { RunQueriesService } from './run-queries.service';

const reader = runtimeFor('claude').logEvent;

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

/** Writes the output of a shell step where the step writes it: the run's log folder. */
const shellOutput = (root: string, key: string, phase: string, body: string) =>
  writeFile(runLogPath(root, key, `${phase}-output`), body);

describe('step log api', () => {
  it('serves the output of a shell step from the run log folder by its path, and its size', async () => {
    await withApp(async (queries, app, root) => {
      const run = await save(app.get(RunRepository), 'proj-1', 'checks', 'waiting');
      const visits = app.get(VisitRepository);
      await visits.finishVisit(run, { ...repositoryVisit(), step: 'checks' });
      await shellOutput(root, 'proj-1', 'setup', 'installing\n');
      await shellOutput(root, 'proj-1', 'checks', 'checking\n');
      const setup = await queries.stepLog('proj-1', 'setup', null);
      expect(setup).toEqual({ text: 'installing\n', from: 0, length: 11 });
      const asked = await queries.stepLog('proj-1', 'setup', null, { messages: '1' });
      expect(asked.messages).toEqual(logMessages('installing\n', reader));
      expect((await queries.stepLog('proj-1', 'checks', null)).text).toBe('checking\n');
      expect((await queries.step('proj-1', 'checks')).visits[0].logBytes).toBe('checking\n'.length);
    });
  });

  it('gives an agent visit no log size and no log, though a file of that name is in data/', async () => {
    await withApp(async (queries, app, root) => {
      const run = await save(app.get(RunRepository), 'proj-2', 'implement', 'waiting');
      const stat = await app.get(VisitRepository).finishVisit(run, { ...repositoryVisit(), step: 'implement' });
      stat.attemptId = 'att-1';
      await app.get(VisitRepository).saveStat(stat);
      await writeFile(join(root, 'data', 'proj-2-implement-att-1-output.txt'), 'old output\n');
      expect((await queries.step('proj-2', 'implement')).visits[0].logBytes).toBe(0);
      await expect(queries.stepLog('proj-2', 'implement', 'att-1')).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  it('answers an empty file with an empty log', async () => {
    await withApp(async (queries, app, root) => {
      await save(app.get(RunRepository), 'proj-3', 'plan', 'waiting');
      await shellOutput(root, 'proj-3', 'setup', '');
      expect((await queries.stepLog('proj-3', 'setup', null)).text).toBe('');
    });
  });

  it('refuses paths, unknown runs, unknown steps and missing files with 404, and creates no folder', async () => {
    await withApp(async (queries, app, root) => {
      await save(app.get(RunRepository), 'proj-4', 'implement', 'waiting');
      const refused = [
        ['../..', 'setup'],
        ['/etc', 'setup'],
        ['nope', 'setup'],
        ['proj-4', '../../etc/passwd'],
        ['proj-4', '/etc/passwd'],
        ['proj-4', 'swarmloop'],
        ['proj-4', 'commit'],
        ['proj-4', 'plan'],
        ['proj-4', 'setup'],
      ] as const;
      for (const [key, step] of refused) {
        await expect(queries.stepLog(key, step, null)).rejects.toBeInstanceOf(NotFoundException);
      }
      expect(existsSync(runLogDir(root, 'proj-4'))).toBe(false);
    });
  });

  describe('paging', () => {
    const numbered = Array.from({ length: 10 }, (_, index) => `line ${index + 1}\n`).join('');

    async function seeded(test: (queries: RunQueriesService) => Promise<void>): Promise<void> {
      await withApp(async (queries, app, root) => {
        await save(app.get(RunRepository), 'proj-5', 'implement', 'waiting');
        await shellOutput(root, 'proj-5', 'setup', numbered);
        await test(queries);
      });
    }

    it('answers the last bytes first, an earlier slice by before, and starts each slice at a line start', async () => {
      await seeded(async (queries) => {
        const read = (paging: { before?: string; size?: string }) =>
          queries.stepLog('proj-5', 'setup', null, { ...paging, messages: '1' });
        const last = await read({ size: '20' });
        expect(last).toEqual({
          text: 'line 9\nline 10\n',
          length: numbered.length,
          from: numbered.length - 15,
          messages: logMessages('line 9\nline 10\n', reader),
        });
        const earlier = await read({ before: String(last.from), size: '20' });
        expect(earlier.text).toBe('line 7\nline 8\n');
        expect(earlier.from).toBe(last.from - 14);
        expect((await read({ before: '14', size: '20' })).text).toBe('line 1\nline 2\n');
        expect(await read({ size: '1000' })).toEqual({
          text: numbered,
          length: numbered.length,
          from: 0,
          messages: logMessages(numbered, reader),
        });
        expect((await read({})).text).toBe(numbered);
      });
    });

    it('serves a slice with no newline from its own start, so a long line still pages', async () => {
      await withApp(async (queries, app, root) => {
        await save(app.get(RunRepository), 'proj-7', 'implement', 'waiting');
        await shellOutput(root, 'proj-7', 'setup', `a\n${'x'.repeat(30)}\n`);
        const read = await queries.stepLog('proj-7', 'setup', null, { size: '10' });
        expect(read).toMatchObject({ text: 'xxxxxxxxx\n', from: 23 });
      });
    });

    it('reads one slice of a long log and never the whole file', async () => {
      await withApp(async (queries, app, root) => {
        await save(app.get(RunRepository), 'proj-8', 'implement', 'waiting');
        const body = Array.from({ length: 20_000 }, (_, index) => `line ${index}`).join('\n');
        await shellOutput(root, 'proj-8', 'setup', body);
        const whole = jest.spyOn(fsPromises, 'readFile');
        try {
          const read = await queries.stepLog('proj-8', 'setup', null, { size: '100' });
          expect(read.length).toBe(Buffer.byteLength(body));
          expect(Buffer.byteLength(read.text)).toBeLessThanOrEqual(100);
          expect(read.text.endsWith('line 19999')).toBe(true);
          expect(whole).not.toHaveBeenCalled();
        } finally {
          whole.mockRestore();
        }
      });
    });

    it('redacts the slice', async () => {
      await withApp(async (queries, app, root) => {
        await save(app.get(RunRepository), 'proj-6', 'implement', 'waiting');
        await shellOutput(root, 'proj-6', 'setup', 'a\npush ghp_abcdef123456 done\nb\n');
        const tail = await queries.stepLog('proj-6', 'setup', null, { size: '30' });
        expect(tail.text).toBe('push *** done\nb\n');
        expect(tail.length).toBe('a\npush ghp_abcdef123456 done\nb\n'.length);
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
        const last = await queries.stepLog('proj-8', 'checks', null, { command: '0', size: '30', messages: '1' });
        expect(last).toMatchObject({ text: 'line 49998\nline 49999\n', length: Buffer.byteLength(body) });
        const earlier = await queries.stepLog('proj-8', 'checks', 'att-1', {
          command: '0',
          before: String(last.from),
          size: '12',
          messages: '1',
        });
        expect(earlier.text).toBe('line 49997\n');
        expect(last.messages).toEqual(logMessages('line 49998\nline 49999\n', reader));
        expect(earlier.messages).toEqual(logMessages('line 49997\n', reader));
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
