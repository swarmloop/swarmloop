import { join } from 'path';
import { writeFileSync } from 'fs';
import { checkOutputPath } from '../../../core/output/check-output';
import { DocumentRepository } from '../../../history/documents/document.repository';
import { CheckCommandRepository } from '../../../history/commands/check-command.repository';
import { repositoryVisit } from '../../../history/repository.spec-helpers';
import { VisitRepository } from '../../../history/visits/visit.repository';
import { copyMainWithOrigin, git } from '../../../testing/git-fixture';
import { REASON } from '../../../contract/states/run-state';
import { stoppedWords } from '../../../contract/states/state-words';
import { plannerFacts, stopFactsOf } from '../../backlog/planner/planner-facts.spec-helpers';
import { stopEventOf, stopKeyOf, type StopFacts } from './stop-facts';

type Harness = Awaited<ReturnType<typeof plannerFacts>>;

const refused = { code: 'GIT_RULES', message: 'the branch was refused' };

async function runOf(h: Harness, key: string) {
  return (await h.runs.findRun(key)) as NonNullable<Awaited<ReturnType<typeof h.runs.findRun>>>;
}

async function withFacts(body: (h: Harness, facts: StopFacts) => Promise<void>): Promise<void> {
  const h = await plannerFacts();
  try {
    await body(h, stopFactsOf(h.app));
  } finally {
    await h.close();
  }
}

const hundred = Array.from({ length: 100 }, (_, index) => `line ${index + 1}`).join('\n');

/** A finished visit of `step` whose error document is `body`, the text the failed step's window shows. */
async function errorOf(h: Harness, key: string, step: string, body: string): Promise<void> {
  const run = (await h.runs.findRun(key)) as NonNullable<Awaited<ReturnType<typeof h.runs.findRun>>>;
  const document = { kind: 'error', fileName: 'error.md', body };
  await h.app.get(VisitRepository).finishVisit(run, { ...repositoryVisit(), step, document });
}

describe('StopFacts', () => {
  it('names the run, its step, its reason code and message, and the heads of its work trees', () =>
    withFacts(async (h, facts) => {
      await h.addRun('run-1');
      await h.endRun('run-1', 'failed', 'implement', 'stopped', {
        code: 'GIT_RULES',
        message: 'the branch was refused',
      });
      const { clone } = copyMainWithOrigin(join(h.root, 'worktrees', 'run-1'), 'web');
      const run = (await h.runs.findRun('run-1')) as NonNullable<Awaited<ReturnType<typeof h.runs.findRun>>>;

      expect(await facts.of(run)).toMatchObject({
        endRun: 'run-1',
        endStep: 'implement',
        endCode: 'GIT_RULES',
        endReason: 'the branch was refused',
        endHeads: `web=${git(clone, ['rev-parse', 'HEAD'])}`,
      });
    }));

  it('cuts the end of the log to its last lines, and says how many lines are left out and where the whole is', () =>
    withFacts(async (h, facts) => {
      await h.addRun('run-1');
      await h.endRun('run-1', 'failed', 'implement', 'stopped');
      await errorOf(h, 'run-1', 'implement', hundred);
      const run = (await h.runs.findRun('run-1')) as NonNullable<Awaited<ReturnType<typeof h.runs.findRun>>>;

      const { endLog } = await facts.of(run);

      const lines = endLog.split('\n');
      expect(lines[0]).toBe('40 earlier lines are left out; the whole text is on the run page /runs/run-1/implement.');
      expect(lines).toHaveLength(61);
      expect(lines.at(-1)).toBe('line 100');
    }));

  it('reads the failed check commands after the error in the log', () =>
    withFacts(async (h, facts) => {
      await h.addRun('run-1');
      await h.endRun('run-1', 'failed', 'checks', 'stopped');
      await errorOf(h, 'run-1', 'checks', 'the checks failed');
      const run = (await h.runs.findRun('run-1')) as NonNullable<Awaited<ReturnType<typeof h.runs.findRun>>>;
      const row = { runId: run.id, attemptId: 'att-1', repo: 'web' };
      await h.app.get(CheckCommandRepository).add({
        ...row,
        command: 'npm run lint',
        name: 'lint',
        commandIndex: 0,
        status: 'failed',
        exitCode: 1,
      });
      writeFileSync(checkOutputPath(h.root, 'run-1', 'checks', 'att-1', 0), 'lint broke');

      expect((await facts.of(run)).endLog).toBe('the checks failed\n\nweb: lint\nlint broke');
    }));

  it('gives an empty log for a run whose step left no text', () =>
    withFacts(async (h, facts) => {
      await h.addRun('run-1');
      await h.endRun('run-1', 'failed', 'implement', 'stopped');
      const run = (await h.runs.findRun('run-1')) as NonNullable<Awaited<ReturnType<typeof h.runs.findRun>>>;

      expect((await facts.of(run)).endLog).toBe('');
    }));

  describe('a stop whose step left no text', () => {
    const notes = '## checks\nlooks: the browser test saves no screenshot of menu-open\n';

    async function stoppedWith(h: Harness, code: string) {
      await h.addRun('run-1');
      await h.endRun('run-1', 'waiting', 'implement', 'waiting', { code, message: 'implement ran 9 times' });
      const run = await runOf(h, 'run-1');
      await h.app.get(DocumentRepository).putDocument(run, 'return', notes);
      return run;
    }

    it('carries the notes of the last return as the log at the loop limit', () =>
      withFacts(async (h, facts) => {
        const run = await stoppedWith(h, REASON.loopLimit);

        expect((await facts.of(run)).endLog).toBe(notes.trimEnd());
      }));

    it('stays empty for another reason', () =>
      withFacts(async (h, facts) => {
        const run = await stoppedWith(h, REASON.stopped);

        expect((await facts.of(run)).endLog).toBe('');
      }));

    it('keeps the text the step left, without the notes', () =>
      withFacts(async (h, facts) => {
        const run = await stoppedWith(h, REASON.loopLimit);
        await errorOf(h, 'run-1', 'implement', 'the agent failed');

        expect((await facts.of(run)).endLog).toBe('the agent failed');
      }));
  });

  it('gives no heads for a run with no work tree', () =>
    withFacts(async (h, facts) => {
      await h.addRun('run-1');
      await h.endRun('run-1', 'failed', 'implement', 'stopped');
      const run = (await h.runs.findRun('run-1')) as NonNullable<Awaited<ReturnType<typeof h.runs.findRun>>>;

      expect((await facts.of(run)).endHeads).toBe('');
    }));
});

describe('stopEventOf and stopKeyOf', () => {
  it('reads the since of the Stop that stopped a run', () =>
    withFacts(async (h) => {
      await h.addRun('run-1');
      await h.moveRun('run-1', {
        status: 'stopped',
        currentStep: 'implement',
        reason: { code: REASON.stopped, message: stoppedWords() },
      });

      expect(stopEventOf(await runOf(h, 'run-1'))).toBe(h.clock.iso());
    }));

  it('stamps a waiting held run with the since of its wait, and a failed run with its end', () =>
    withFacts(async (h) => {
      await h.addRun('run-1');
      await h.endRun('run-1', 'waiting', 'implement', 'stopped', refused);
      await h.addRun('run-2');
      await h.endRun('run-2', 'failed', 'implement', 'stopped', refused);

      expect(stopEventOf(await runOf(h, 'run-1'))).toBe(h.clock.iso());
      expect(stopEventOf(await runOf(h, 'run-2'))).toBe(h.clock.iso());
    }));

  it('keys one wait the same on every read, and a wait entered again apart', () =>
    withFacts(async (h) => {
      await h.addRun('run-1');
      await h.endRun('run-1', 'waiting', 'implement', 'stopped', refused);
      const first = stopKeyOf('run-1', stopEventOf(await runOf(h, 'run-1')));

      h.clock.advance(1_000);
      await h.moveRun('run-1', { status: 'waiting', currentStep: 'implement', reason: refused });
      expect(stopKeyOf('run-1', stopEventOf(await runOf(h, 'run-1')))).toBe(first);

      await h.moveRun('run-1', { status: 'running', currentStep: 'implement' });
      h.clock.advance(1_000);
      await h.moveRun('run-1', { status: 'waiting', currentStep: 'implement', reason: refused });
      expect(stopKeyOf('run-1', stopEventOf(await runOf(h, 'run-1')))).not.toBe(first);
    }));
});
